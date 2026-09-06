/**
 * Shared shape for the two `openEventStream` arms (`sse.ts` / `sse.web.ts`).
 *
 * Lives in its own module because platform-variant files are resolved by Metro
 * suffix and cannot import types from each other — and because a type shared by
 * both arms is exactly the "extract shared code rather than copying" that
 * `ui/CONVENTIONS.md` asks for.
 */
export type EventStreamHandlers = {
  /** One `status` event: the raw JSON text of a `StatusEvent`. */
  onStatus: (json: string) => void;
  /** One `log_stream` event: the raw JSON text of a `LogStreamEvent`. */
  onLog: (json: string) => void;
  /** The stream dropped or failed to open. Reconnection policy is the caller's. */
  onError: () => void;
};

/**
 * A transport-neutral unsubscribe handle.
 *
 * Structurally identical to `StatusSubscription` in the BLE service, but
 * declared here so the Wi-Fi transport does not have to depend on the Bluetooth
 * one for a `{ remove() }`, and so callers holding a handle from either
 * transport do not have to cast.
 */
export type StreamHandle = {
  remove: () => void;
  ready: Promise<void>;
};
