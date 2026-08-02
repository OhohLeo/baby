import { fetchWithTimeout, HttpTimeoutError, withHttpRetries } from '@/services/http-retry';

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
