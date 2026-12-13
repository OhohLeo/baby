import { fetchWithTimeout, HttpTimeoutError, withHttpRetries } from '@/services/http-retry';
import {
  fetchClock,
  fetchBatteryStatus,
  fetchPhotoIndex,
  fetchStatus,
  postBluetooth,
  postCapture,
  postClock,
} from '@/services/http';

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
  // made every retry budget a no-op on device: the health probe gave up after
  // one attempt, so the app declared a perfectly good device unreachable.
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
  it.each(['wifi_sta', 'wifi_hotspot', 'ble', 'idle', 'ethernet_reserved'])(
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

  it('carries taken_at as takenAt when the device clock was set', async () => {
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 42, taken_at: 1765622220 }),
    })) as unknown as typeof fetch;

    const outcome = await postCapture('http://device', { timeoutMs: 1000, retryDelaysMs: [] });
    expect(outcome).toStrictEqual({ kind: 'captured', id: 42, takenAt: 1765622220 });
  });

  it.each([
    ['absent', {}],
    ['negative', { taken_at: -1 }],
    ['zero', { taken_at: 0 }],
    ['a second before 2024', { taken_at: 1704067199 }],
    ['a second after 2037', { taken_at: 2145916800 }],
    ['fractional', { taken_at: 1765622220.5 }],
    ['a string', { taken_at: '1765622220' }],
    ['null', { taken_at: null }],
  ])('still reports the capture, undated, when taken_at is %s', async (_label, extra) => {
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 42, ...extra }),
    })) as unknown as typeof fetch;

    const outcome = await postCapture('http://device', { timeoutMs: 1000, retryDelaysMs: [] });
    // toStrictEqual: no `takenAt` key at all, not one holding `undefined`.
    expect(outcome).toStrictEqual({ kind: 'captured', id: 42 });
  });

  it('accepts taken_at at both range bounds', async () => {
    for (const takenAt of [1704067200, 2145916799]) {
      globalThis.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ id: 1, taken_at: takenAt }),
      })) as unknown as typeof fetch;
      await expect(
        postCapture('http://device', { timeoutMs: 1000, retryDelaysMs: [] }),
      ).resolves.toEqual({ kind: 'captured', id: 1, takenAt });
    }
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

describe('fetchPhotoIndex', () => {
  const originalFetch = globalThis.fetch;
  const FAST = { timeoutMs: 1000, retryDelaysMs: [] };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
  });

  function respond(body: unknown, status = 200) {
    const mock = jest.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    })) as unknown as typeof fetch;
    globalThis.fetch = mock;
    return mock as unknown as jest.Mock;
  }

  it('parses a page of the index', async () => {
    respond({ latest: 447, photos: [{ id: 447, bytes: 412300 }] });
    await expect(fetchPhotoIndex('http://device', {}, FAST)).resolves.toEqual({
      latest: 447,
      photos: [{ id: 447, bytes: 412300 }],
    });
  });

  it('sends no query at all when neither parameter is given', async () => {
    const mock = respond({ latest: 0, photos: [] });
    await fetchPhotoIndex('http://device', {}, FAST);
    expect(mock.mock.calls[0][0]).toBe('http://device/photos');
  });

  it('passes after and limit through as query parameters', async () => {
    const mock = respond({ latest: 9, photos: [] });
    await fetchPhotoIndex('http://device', { after: 5, limit: 200 }, FAST);
    expect(mock.mock.calls[0][0]).toBe('http://device/photos?after=5&limit=200');
  });

  it('sends after=0, which is a real cursor and not an absent one', async () => {
    const mock = respond({ latest: 9, photos: [] });
    await fetchPhotoIndex('http://device', { after: 0 }, FAST);
    expect(mock.mock.calls[0][0]).toBe('http://device/photos?after=0');
  });

  it('reports 404 as an empty index, not a failure', async () => {
    // Firmware predating this endpoint answers 404. "No photos yet" is the
    // truth for such a device; a failure banner would not be, and there is
    // nothing the user could do about it either way.
    respond({}, 404);
    await expect(fetchPhotoIndex('http://device', {}, FAST)).resolves.toEqual({
      latest: 0,
      photos: [],
    });
  });

  it('throws on an out-of-contract status', async () => {
    respond({}, 500);
    await expect(fetchPhotoIndex('http://device', {}, FAST)).rejects.toThrow('/photos');
  });

  it('throws rather than merging a body it cannot validate', async () => {
    // An index the app cannot trust must not reach the store, where it would
    // outlive the session.
    respond({ latest: 'soon', photos: [] });
    await expect(fetchPhotoIndex('http://device', {}, FAST)).rejects.toThrow();
  });

  it('parses taken_at when present and leaves it absent when not', async () => {
    respond({
      latest: 447,
      photos: [
        { id: 447, bytes: 412300, taken_at: 1765622220 },
        { id: 446, bytes: 398112 },
      ],
    });
    const page = await fetchPhotoIndex('http://device', {}, FAST);
    expect(page.photos[0]).toEqual({ id: 447, bytes: 412300, taken_at: 1765622220 });
    expect(page.photos[1]).toEqual({ id: 446, bytes: 398112 });
    expect(page.photos[1]).not.toHaveProperty('taken_at', expect.anything());
  });

  it('drops an out-of-contract taken_at without failing the page', async () => {
    // One bad entry must not throw away every other entry on its page: the
    // index is the archive's backbone.
    respond({
      latest: 9,
      photos: [
        { id: 9, bytes: 1, taken_at: 1765622220 },
        { id: 8, bytes: 1, taken_at: -1765622220 },
        { id: 7, bytes: 1, taken_at: 1704067199 },
        { id: 6, bytes: 1, taken_at: 2145916800 },
        { id: 5, bytes: 1, taken_at: 1765622220.25 },
        { id: 4, bytes: 1, taken_at: '1765622220' },
        { id: 3, bytes: 1, taken_at: null },
        { id: 2, bytes: 1, taken_at: 1704067200 },
        { id: 1, bytes: 1, taken_at: 2145916799 },
      ],
    });
    const page = await fetchPhotoIndex('http://device', {}, FAST);
    expect(page.photos.map((p) => p.id)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(page.photos.map((p) => (p as { taken_at?: number }).taken_at)).toEqual([
      1765622220,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1704067200,
      2145916799,
    ]);
  });

  it('still rejects a page whose required fields are broken, taken_at or not', async () => {
    respond({ latest: 2, photos: [{ id: 2, taken_at: 1765622220 }] });
    await expect(fetchPhotoIndex('http://device', {}, FAST)).rejects.toThrow();
  });

  it('rejects a non-integer id rather than rounding it', async () => {
    respond({ latest: 2, photos: [{ id: 1.5, bytes: 10 }] });
    await expect(fetchPhotoIndex('http://device', {}, FAST)).rejects.toThrow();
  });
});

describe('fetchPhotoIndex paging cursors', () => {
  const originalFetch = globalThis.fetch;
  const FAST = { timeoutMs: 1000, retryDelaysMs: [] };

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('walks backwards with before, which after cannot express', () => {
    const mock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ latest: 447, photos: [] }),
    })) as unknown as typeof fetch;
    globalThis.fetch = mock;

    return fetchPhotoIndex('http://device', { before: 248, limit: 200 }, FAST).then(() => {
      expect((mock as unknown as jest.Mock).mock.calls[0][0]).toBe(
        'http://device/photos?before=248&limit=200',
      );
    });
  });
});

describe('postClock', () => {
  const originalFetch = globalThis.fetch;
  const ONE_SHOT = { timeoutMs: 1000, retryDelaysMs: [] };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
  });

  function stubClock(status: number, body: unknown): jest.Mock {
    const fetchMock = jest.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  const SET = { set: true, utc: 1765625400, utc_offset: 60 };

  it('POSTs both values as query parameters with NO body and NO headers', async () => {
    const fetchMock = stubClock(200, SET);

    await postClock('http://device', 1765625400, 60, ONE_SHOT);

    expect(fetchMock.mock.calls[0][0]).toBe('http://device/clock?utc=1765625400&utc_offset=60');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('POST');
    // A body or a Content-Type would make it a preflighted CORS request.
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  });

  it('writes a negative offset with its sign and never a "+"', async () => {
    const fetchMock = stubClock(200, { set: true, utc: 1765625400, utc_offset: -300 });
    await postClock('http://device', 1765625400, -300, ONE_SHOT);
    expect(fetchMock.mock.calls[0][0]).toBe('http://device/clock?utc=1765625400&utc_offset=-300');

    stubClock(200, SET);
    await postClock('http://device', 1765625400, 330, ONE_SHOT);
    const url = (globalThis.fetch as unknown as jest.Mock).mock.calls[0][0] as string;
    expect(url).toBe('http://device/clock?utc=1765625400&utc_offset=330');
    expect(url).not.toContain('+');
  });

  it('returns the state now in force on 200', async () => {
    stubClock(200, SET);
    await expect(postClock('http://device', 1765625400, 60, ONE_SHOT)).resolves.toEqual(SET);
  });

  it('reads a 200 set:false as unset, dropping any numbers it carries', async () => {
    stubClock(200, { set: false, utc: 1765625400 });
    await expect(postClock('http://device', 1765625400, 60, ONE_SHOT)).resolves.toStrictEqual({
      set: false,
    });
  });

  it.each([
    ['400 (values refused)', 400, { error: 'INVALID_CLOCK' }],
    ['404 (older firmware)', 404, { error: 'NOT_FOUND' }],
    ['500 (out of contract)', 500, {}],
    ['418 (out of contract)', 418, {}],
  ])('returns null on %s without retrying', async (_label, status, body) => {
    const fetchMock = stubClock(status, body);
    await expect(
      postClock('http://device', 1765625400, 60, { timeoutMs: 1000, retryDelaysMs: [10, 10] }),
    ).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['set:true without utc', { set: true, utc_offset: 60 }],
    ['set:true without utc_offset', { set: true, utc: 1765625400 }],
    ['utc out of range', { set: true, utc: 1704067199, utc_offset: 60 }],
    ['utc_offset not a multiple of 15', { set: true, utc: 1765625400, utc_offset: 61 }],
    ['utc_offset out of range', { set: true, utc: 1765625400, utc_offset: 855 }],
    ['set as a string', { set: '1', utc: 1765625400, utc_offset: 60 }],
    ['no set at all', { utc: 1765625400, utc_offset: 60 }],
    ['a non-object body', 'ok'],
    ['null', null],
  ])('returns null for a 200 body with %s', async (_label, body) => {
    stubClock(200, body);
    await expect(postClock('http://device', 1765625400, 60, ONE_SHOT)).resolves.toBeNull();
  });

  it('returns null for a 200 whose body is not JSON', async () => {
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    })) as unknown as typeof fetch;
    await expect(postClock('http://device', 1765625400, 60, ONE_SHOT)).resolves.toBeNull();
  });

  it('makes exactly one attempt and rejects on a network error with no retry budget', async () => {
    const fetchMock = jest.fn(async () => {
      throw new TypeError('Network request failed');
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await expect(postClock('http://device', 1765625400, 60, ONE_SHOT)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects with a timeout error once its single budget runs out', async () => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        }),
    ) as unknown as typeof fetch;

    const p = postClock('http://device', 1765625400, 60, {
      timeoutsMs: [3000],
      retryDelaysMs: [],
    });
    const rejection = expect(p).rejects.toBeInstanceOf(HttpTimeoutError);
    await jest.advanceTimersByTimeAsync(3000);
    await rejection;
  });
});

describe('fetchClock', () => {
  const originalFetch = globalThis.fetch;
  const ONE_SHOT = { timeoutMs: 1000, retryDelaysMs: [] };

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('GETs <base>/clock and parses either state', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ set: false }),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(fetchClock('http://device', ONE_SHOT)).resolves.toEqual({ set: false });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://device/clock');
    // Default method (GET), no body.
    expect(init.method).toBeUndefined();
    expect(init.body).toBeUndefined();
  });

  it('returns null on a 404 from older firmware', async () => {
    globalThis.fetch = jest.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    await expect(fetchClock('http://device', ONE_SHOT)).resolves.toBeNull();
  });
});

describe('optional battery HTTP read', () => {
  const status = { supported: true, voltage_mv: 3920, level_pct: 72, charge_state: 'charging' };
  afterEach(() => jest.restoreAllMocks());
  it('validates the battery response', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => status });
    await expect(fetchBatteryStatus('http://device')).resolves.toEqual(status);
    expect(global.fetch).toHaveBeenCalledWith('http://device/battery', expect.any(Object));
  });
  it.each([404, 500])('ignores optional HTTP %s without retries', async (code) => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: code });
    await expect(fetchBatteryStatus('http://device')).resolves.toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
  it('ignores a network failure', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    await expect(fetchBatteryStatus('http://device')).resolves.toBeNull();
  });
  it('ignores invalid JSON or incompatible data', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ ...status, voltage_mv: 6000 }) });
    await expect(fetchBatteryStatus('http://device')).resolves.toBeNull();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => {
        throw new Error('JSON');
      },
    });
    await expect(fetchBatteryStatus('http://device')).resolves.toBeNull();
  });
});
