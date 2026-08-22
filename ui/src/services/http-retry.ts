/**
 * Per-attempt AbortController budgets. Escalates so device-side bring-up lag
 * (slow ARP / a HTTP server still starting / modem power save) can still
 * succeed on later tries. (BLE is fully torn down while Wi-Fi is up — the
 * exclusivity invariant — so coexistence starvation is no longer the case
 * this exists for.)
 */
export const HTTP_TIMEOUTS_MS = [5000, 10000, 15000, 20000] as const;

/** First-attempt timeout — kept for call sites that need a single budget. */
export const HTTP_TIMEOUT_MS = HTTP_TIMEOUTS_MS[0];

/**
 * Back-off before each retry after a timeout / transport failure.
 * Length = HTTP_TIMEOUTS_MS.length - 1.
 */
export const HTTP_RETRY_DELAYS_MS = [500, 1000, 2000] as const;

export class HttpTimeoutError extends Error {
  constructor(message = 'HTTP request timed out') {
    super(message);
    this.name = 'HttpTimeoutError';
  }
}

export type HttpRequestOptions = {
  /**
   * Fixed timeout applied to every attempt. When set, overrides `timeoutsMs`
   * and uses `retryDelaysMs.length + 1` attempts (or 1 if no delays).
   */
  timeoutMs?: number;
  /** Per-attempt timeouts. Defaults to HTTP_TIMEOUTS_MS. */
  timeoutsMs?: readonly number[];
  retryDelaysMs?: readonly number[];
  /** Fired before each retry (not before the first attempt). */
  onRetry?: (attempt: number) => void;
  /** Fired when the attempt sequence ends (success or final failure). */
  onSettled?: () => void;
  /**
   * Minimum wall-clock per attempt for RETRYABLE failures. A route that does
   * not exist yet rejects instantly (ConnectException — no timeout is ever
   * consumed), which collapses the whole retry budget to the sum of the
   * delays. Padding each instant failure up to this floor makes the budget
   * mean wall-clock time again. Non-retryable errors and successes are
   * never delayed.
   */
  attemptFloorMs?: number;
};

/**
 * Transport-level failures that are worth another attempt.
 *
 * The web spec says `fetch` rejects with a `TypeError` on a network error, and
 * that is what the browser does — but React Native on Android rejects with a
 * PLAIN `Error` carrying the Java cause, e.g.
 *   `fetch failed: java.net.ConnectException: Failed to connect to /192.168.4.1:80`
 *
 * Matching only `TypeError` therefore made `withHttpRetries` give up after a
 * single attempt on the exact case it exists for — a device that is not
 * reachable *yet* — which silently disabled every retry budget on device.
 */
const RETRYABLE_NETWORK_ERROR =
  /network request failed|failed to connect|connectexception|sockettimeout|unreachable|econnrefused|econnreset|etimedout|fetch failed/i;

function isRetryableError(err: unknown): boolean {
  if (err instanceof HttpTimeoutError) {
    return true;
  }
  if (err instanceof TypeError) {
    // fetch() network failure ("Failed to fetch", etc.).
    return true;
  }
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    return err.name === 'AbortError';
  }
  if (err instanceof Error && RETRYABLE_NETWORK_ERROR.test(err.message)) {
    return true;
  }
  return false;
}

function resolveTimeouts(options?: HttpRequestOptions): readonly number[] {
  if (options?.timeoutMs != null) {
    const delays = options.retryDelaysMs ?? HTTP_RETRY_DELAYS_MS;
    return Array.from({ length: delays.length + 1 }, () => options.timeoutMs!);
  }
  return options?.timeoutsMs ?? HTTP_TIMEOUTS_MS;
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: unknown) {
    if (
      (typeof DOMException !== 'undefined' &&
        err instanceof DOMException &&
        err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      throw new HttpTimeoutError();
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Run `attempt(timeoutMs)` with timeout/transport retries. Non-retryable
 * errors and successful returns are terminal. `onRetry` / `onSettled` drive
 * the green HTTP-retry spinner beside the Wi-Fi glyph.
 */
export async function withHttpRetries<T>(
  attempt: (timeoutMs: number) => Promise<T>,
  options?: HttpRequestOptions,
): Promise<T> {
  const timeouts = resolveTimeouts(options);
  const delays = options?.retryDelaysMs ?? HTTP_RETRY_DELAYS_MS;
  const maxAttempts = timeouts.length;
  let lastError: unknown;

  try {
    for (let i = 0; i < maxAttempts; i++) {
      if (i > 0) {
        options?.onRetry?.(i);
        const delay = delays[Math.min(i - 1, delays.length - 1)] ?? 0;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      const attemptStart = Date.now();
      try {
        return await attempt(timeouts[i]!);
      } catch (err: unknown) {
        lastError = err;
        if (!isRetryableError(err) || i === maxAttempts - 1) {
          throw err;
        }
        const floor = options?.attemptFloorMs ?? 0;
        const elapsed = Date.now() - attemptStart;
        if (elapsed < floor) {
          await new Promise((resolve) => setTimeout(resolve, floor - elapsed));
        }
      }
    }
    throw lastError ?? new Error('HTTP request failed after all retries');
  } finally {
    options?.onSettled?.();
  }
}
