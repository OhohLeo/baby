import { fetchWithTimeout, HttpTimeoutError, withHttpRetries } from '@/services/http-retry';
import { fetchStatus, postBluetooth, postCapture } from '@/services/http';
import {
  SOFTAP_HEALTH_RETRY_DELAYS_MS,
  SOFTAP_HEALTH_TIMEOUTS_MS,
  SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS,
  SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS,
  SOFTAP_JOINED_HEALTH_TIMEOUTS_MS,
} from '@/constants/ble';

describe('withHttpRetries', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns on first success without calling onRetry', async () => {
    const onRetry = jest.fn();
    const onSettled = jest.fn();
    const p = withHttpRetries(async () => 'ok', {
      onRetry,
      onSettled,
      timeoutsMs: [100],
      retryDelaysMs: [],
    });
    await expect(p).resolves.toBe('ok');
    expect(onRetry).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('retries timeout errors then succeeds with escalating budgets', async () => {
    const onRetry = jest.fn();
    const seenTimeouts: number[] = [];
    let calls = 0;
    const p = withHttpRetries(
      async (timeoutMs) => {
        seenTimeouts.push(timeoutMs);
        calls += 1;
        if (calls < 3) {
          throw new HttpTimeoutError();
        }
        return 'ok';
      },
      { onRetry, timeoutsMs: [50, 100, 150], retryDelaysMs: [10, 10] },
    );

    await Promise.resolve();
    expect(onRetry).toHaveBeenCalledWith(1);
    await jest.advanceTimersByTimeAsync(10);
    expect(onRetry).toHaveBeenCalledWith(2);
    await jest.advanceTimersByTimeAsync(10);

    await expect(p).resolves.toBe('ok');
    expect(calls).toBe(3);
    expect(seenTimeouts).toEqual([50, 100, 150]);
  });

  it('does not retry non-timeout errors', async () => {
    const onRetry = jest.fn();
    const p = withHttpRetries(
      async () => {
        throw new Error('validation');
      },
      { onRetry, timeoutsMs: [100, 100], retryDelaysMs: [10] },
    );
    await expect(p).rejects.toThrow('validation');
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('attemptFloorMs pads instantly-rejected retryable attempts up to the floor', async () => {
    // A route that does not exist yet (DHCP still pending on a just-bound
    // specifier network) rejects with ConnectException in ~0 ms — without the
    // floor the whole budget collapses to the sum of the delays.
    const attemptTimes: number[] = [];
    let calls = 0;
    const p = withHttpRetries(
      async () => {
        attemptTimes.push(Date.now());
        calls += 1;
        if (calls < 3) {
          throw new Error('java.net.ConnectException: Failed to connect to /192.168.4.1:80');
        }
        return 'ok';
      },
      { timeoutsMs: [50, 50, 50], retryDelaysMs: [10, 10], attemptFloorMs: 500 },
    );

    await jest.advanceTimersByTimeAsync(510);
    await jest.advanceTimersByTimeAsync(510);
    await expect(p).resolves.toBe('ok');

    // Each retry starts no earlier than floor + delay after the previous one.
    expect(attemptTimes[1]! - attemptTimes[0]!).toBeGreaterThanOrEqual(510);
    expect(attemptTimes[2]! - attemptTimes[1]!).toBeGreaterThanOrEqual(510);
  });

  it('attemptFloorMs does not delay successes or non-retryable failures', async () => {
    const ok = withHttpRetries(async () => 'ok', {
      timeoutsMs: [50],
      retryDelaysMs: [],
      attemptFloorMs: 5_000,
    });
    await expect(ok).resolves.toBe('ok');

    const fatal = withHttpRetries(
      async () => {
        throw new Error('validation');
      },
      { timeoutsMs: [50, 50], retryDelaysMs: [10], attemptFloorMs: 5_000 },
    );
    // Rejects immediately — no timer to advance.
    await expect(fatal).rejects.toThrow('validation');
  });

  it('attemptFloorMs does not delay the terminal attempt', async () => {
    const p = withHttpRetries(
      async () => {
        throw new Error('failed to connect');
      },
      { timeoutsMs: [50, 50], retryDelaysMs: [0], attemptFloorMs: 5_000 },
    );
    const rejection = expect(p).rejects.toThrow('failed to connect');
    await jest.advanceTimersByTimeAsync(5_000);
    // The 0 ms retry delay is scheduled only after the floor pad resolves —
    // one more tick runs it. No SECOND floor pad follows the last attempt.
    await jest.advanceTimersByTimeAsync(1);
    await rejection;
  });
});

describe('isRetryableError coverage (via withHttpRetries)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  // React Native on Android rejects a connect failure with a PLAIN Error
  // carrying the Java cause — not the spec's TypeError. Matching only TypeError
  // made every retry budget a no-op on device: the SoftAP health probe gave up
  // after one attempt, so the app declared a perfectly good device unreachable.
  it('retries the React Native Android connect failure', async () => {
    let calls = 0;
    const p = withHttpRetries(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw new Error(
            'fetch failed: java.net.ConnectException: Failed to connect to /192.168.4.1:80',
          );
        }
        return 'ok';
      },
      { timeoutsMs: [50, 50, 50], retryDelaysMs: [10, 10] },
    );
    await jest.advanceTimersByTimeAsync(10);
    await jest.advanceTimersByTimeAsync(10);
    await expect(p).resolves.toBe('ok');
    expect(calls).toBe(3);
  });

  it('still does not retry a genuine application error', async () => {
    let calls = 0;
    const p = withHttpRetries(
      async () => {
        calls += 1;
        throw new Error('Unknown transport');
      },
      { timeoutsMs: [50, 50], retryDelaysMs: [10] },
    );
    await expect(p).rejects.toThrow('Unknown transport');
    expect(calls).toBe(1);
  });
});

describe('fetchWithTimeout', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('maps AbortError to HttpTimeoutError', async () => {
    globalThis.fetch = jest.fn(async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }) as typeof fetch;
    await expect(fetchWithTimeout('http://x', undefined, 1000)).rejects.toBeInstanceOf(
      HttpTimeoutError,
    );
  });
});

describe('fetchStatus transport parsing', () => {
  const originalFetch = globalThis.fetch;

  const stubStatus = (currentTransport: string) => {
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        mode: 'IDLE',
        current_transport: currentTransport,
        storage_free: 1024,
      }),
    })) as unknown as typeof fetch;
  };

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // DeviceTransportSchema is the runtime gate, separate from the TypeScript
  // DeviceTransport union. When it lagged behind the firmware it did not
  // degrade — zod threw and the whole fetchStatus call failed, so a device on
  // BLE reported as unreachable rather than as "on BLE".
  it.each(['wifi_sta', 'wifi_ap', 'wifi_hotspot', 'ble', 'idle', 'ethernet_reserved'])(
    'parses current_transport=%s',
    async (kind) => {
      stubStatus(kind);
      await expect(fetchStatus('http://device')).resolves.toMatchObject({
        current_transport: kind,
      });
    },
  );

  it('rejects an unknown transport kind', async () => {
    stubStatus('carrier_pigeon');
    await expect(fetchStatus('http://device')).rejects.toThrow();
  });
});

describe('SoftAP health budget (manual join)', () => {
  // withHttpRetries derives its attempt count from timeoutsMs and indexes
  // retryDelaysMs by attempt, so a delays array that is not exactly one shorter
  // silently truncates the budget — which is the bug these constants exist to
  // fix (an unreachable SoftAP fails instantly, so the DELAYS are the whole
  // wall clock, not the timeouts).
  it('pairs one delay with every retry', () => {
    expect(SOFTAP_HEALTH_RETRY_DELAYS_MS.length).toBe(SOFTAP_HEALTH_TIMEOUTS_MS.length - 1);
  });

  it('gives the user long enough to switch networks by hand', () => {
    const wallClockMs = SOFTAP_HEALTH_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(wallClockMs).toBeGreaterThanOrEqual(30_000);
    // Must stay inside the firmware's SOFTAP_IDLE_TIMEOUT_MS (160 s) or the AP
    // is torn down mid-probe. That bound — not the BLE heartbeat — is what
    // matters now: the SoftAP owns its own lifetime and survives the BLE central
    // leaving, and every /health attempt that lands resets its idle deadline.
    expect(wallClockMs).toBeLessThan(160_000);
  });
});

describe('postCapture', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('returns captured with the id on 200', async () => {
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 42 }),
    })) as unknown as typeof fetch;

    await expect(
      postCapture('http://device', { timeoutMs: 1000, retryDelaysMs: [] }),
    ).resolves.toEqual({ kind: 'captured', id: 42 });
  });

  it('returns in_progress on 409 without retrying — a capture is already running', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: 'CAPTURE_IN_PROGRESS' }),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      postCapture('http://device', { timeoutMs: 1000, retryDelaysMs: [10, 10] }),
    ).resolves.toEqual({ kind: 'in_progress' });
    // Returned, not thrown — withHttpRetries has nothing to retry.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns failed on 503 without retrying', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'CAPTURE_FAILED' }),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      postCapture('http://device', { timeoutMs: 1000, retryDelaysMs: [10, 10] }),
    ).resolves.toEqual({ kind: 'failed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a network error, then rejects once the budget is exhausted', async () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn(async () => {
      throw new TypeError('Network request failed');
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const p = postCapture('http://device', { timeoutMs: 50, retryDelaysMs: [10] });
    // Attached BEFORE advancing timers: `p` rejects synchronously inside the
    // timer flush below, and nothing would be listening for it yet otherwise.
    const rejection = expect(p).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(10);
    await rejection;

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('postBluetooth', () => {
  // HTTP parity for the BLE SWITCH:ble opcode. Like postCapture, the
  // documented non-2xx answers are RETURNED, not thrown, so withHttpRetries
  // never blind-retries a 409 into hammering a switch already in progress.
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function stubBluetooth(status: number, body: unknown): jest.Mock {
    const fetchMock = jest.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  const ONE_SHOT = { timeoutMs: 1000, retryDelaysMs: [] };

  it('POSTs to <base>/bluetooth with NO body and NO headers (CORS-simple on web)', async () => {
    const fetchMock = stubBluetooth(200, { transport: 'ble', state: 'switching' });

    await postBluetooth('http://device', ONE_SHOT);

    expect(fetchMock.mock.calls[0][0]).toBe('http://device/bluetooth');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('POST');
    // A Content-Type or a body would turn this into a preflighted request,
    // and the firmware's OPTIONS answer is what broke the web switch before.
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  });

  it.each([
    // 200 state:switching — accepted; the connection close that follows is
    // the documented expected teardown.
    [200, { transport: 'ble', state: 'switching' }, { kind: 'switching', transport: 'ble' }],
    // 200 state:active — no-op, BLE already active.
    [200, { transport: 'ble', state: 'active' }, { kind: 'active', transport: 'ble' }],
    // 400 — the device did not recognise the request.
    [400, { error: 'UNKNOWN_TRANSPORT' }, { kind: 'rejected', error: 'UNKNOWN_TRANSPORT' }],
    // 409 — busy/lock; the error names the in-flight work.
    [409, { error: 'CAPTURE_IN_PROGRESS' }, { kind: 'rejected', error: 'CAPTURE_IN_PROGRESS' }],
    [409, { error: 'SWITCH_IN_PROGRESS' }, { kind: 'rejected', error: 'SWITCH_IN_PROGRESS' }],
    // 503 — switch failed, device reverted to the prior active transport.
    [503, { error: 'SWITCH_FAILED' }, { kind: 'failed' }],
  ] as const)('maps a %s %o answer to %o without retrying', async (status, body, expected) => {
    const fetchMock = stubBluetooth(status, body);

    await expect(
      postBluetooth('http://device', { timeoutMs: 1000, retryDelaysMs: [10, 10] }),
    ).resolves.toEqual(expected);
    // Returned, not thrown — withHttpRetries had nothing to retry even with
    // budget left.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to UNKNOWN_TRANSPORT when a 400/409 body is not the contract shape', async () => {
    stubBluetooth(400, { message: 'not-the-contract-field' });

    await expect(postBluetooth('http://device', ONE_SHOT)).resolves.toEqual({
      kind: 'rejected',
      error: 'UNKNOWN_TRANSPORT',
    });
  });

  it('throws on an out-of-contract status instead of inventing an outcome', async () => {
    stubBluetooth(418, {});

    await expect(postBluetooth('http://device', ONE_SHOT)).rejects.toThrow(
      'Unexpected /bluetooth response: 418',
    );
  });
});

describe('SoftAP health budget (programmatic join)', () => {
  // Same structural guard, deliberately different sizing: after `onAvailable`
  // there is no human step left, so this budget must stay short enough that a
  // join which nonetheless fails still falls back to the manual instructions
  // while the device is awake — rather than burning the whole AP idle window.
  it('pairs one delay with every retry', () => {
    expect(SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS.length).toBe(
      SOFTAP_JOINED_HEALTH_TIMEOUTS_MS.length - 1,
    );
  });

  it('spans enough wall clock to survive a slow DHCP lease, but stays inside the AP idle window', () => {
    // Worst case with every attempt padded to the floor (the instant-reject
    // collapse): floors + delays. Must be long enough that a slow specifier
    // network bring-up does not fail the verify (>30 s), yet leave the AP idle
    // timeout (160 s) room to do its job afterwards.
    const worstCaseMs =
      SOFTAP_JOINED_HEALTH_TIMEOUTS_MS.length * SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS +
      SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(worstCaseMs).toBeGreaterThan(30_000);
    expect(worstCaseMs).toBeLessThan(80_000);
  });

  it('is shorter than the manual-join budget it falls back to', () => {
    const joined =
      SOFTAP_JOINED_HEALTH_TIMEOUTS_MS.length * SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS +
      SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    const manual = SOFTAP_HEALTH_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(joined).toBeLessThan(manual);
  });
});
