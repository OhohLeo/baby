import type { EventStreamHandlers, StreamHandle } from '@/services/sse-types';

/**
 * Web arm of the device event stream. The browser ships `EventSource`, so this
 * is the whole implementation — including reconnection, which the spec makes the
 * browser's job.
 *
 * The native arm (`sse.ts`) has to build all of this by hand on incremental XHR;
 * keeping them as platform variants rather than one branching module is what
 * `ui/CONVENTIONS.md` prescribes, and platform variants are exempt from the
 * duplication gate precisely because the two arms are different mechanisms
 * wearing the same shape.
 */
export function openEventStream(
  baseUrl: string,
  opts: { logs?: boolean },
  handlers: EventStreamHandlers,
): StreamHandle {
  const url = `${baseUrl}/events${opts.logs ? '?logs=1' : ''}`;
  const source = new EventSource(url);

  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  source.addEventListener('open', () => resolveReady());
  source.addEventListener('status', (event) => {
    handlers.onStatus((event as MessageEvent<string>).data);
  });
  source.addEventListener('log_stream', (event) => {
    handlers.onLog((event as MessageEvent<string>).data);
  });
  source.addEventListener('error', () => {
    // EventSource reconnects on its own; this is a notification, not a
    // teardown. Only report it so the caller can surface link trouble.
    handlers.onError();
  });

  return {
    remove: () => {
      source.close();
      // Resolve on removal too, so a caller awaiting `ready` on a stream that
      // was closed before it ever opened is not left hanging.
      resolveReady();
    },
    ready,
  };
}
