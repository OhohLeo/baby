/**
 * Per-attempt AbortController budgets. Escalates so BLE+Wi-Fi coexistence
 * lag (slow ARP / HTTP under modem sleep) can still succeed on later tries.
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
};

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
      try {
        return await attempt(timeouts[i]!);
      } catch (err: unknown) {
        lastError = err;
        if (!isRetryableError(err) || i === maxAttempts - 1) {
          throw err;
        }
      }
    }
    throw lastError ?? new Error('HTTP request failed after all retries');
  } finally {
    options?.onSettled?.();
  }
}
