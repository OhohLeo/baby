import type { EventStreamHandlers, StreamHandle } from '@/services/sse-types';

// Native arm of the device event stream.
//
// React Native ships neither `EventSource` nor a streaming `Response.body` —
// which is the whole basis on which SSE was rejected for this app once before
// (features/2026-08-02-1830-52f27a19-core-affinity-split/ui_spec.md O1). That
// premise is true but incomplete: RN's `XMLHttpRequest` delivers INCREMENTALLY,
// and that is the third path. Verified against the installed React Native:
//
//   Libraries/Network/XMLHttpRequest.js
//     :706-715  addEventListener sets _incrementalEvents for 'readystatechange'
//               and 'progress'
//     :572-573  send() enables incremental mode from that flag
//     :379-398  __didReceiveIncrementalData appends to _response and fires
//               readyState LOADING per chunk
//
// So this is a hand-rolled SSE reader on the EXISTING stack, with no new
// dependency — which is what keeps `ui/AGENTS.md`'s dependency lockdown intact.

/**
 * RN appends every chunk to `responseText` and never truncates it, so a
 * long-lived stream grows that buffer without bound. On a log feed that is a
 * memory leak measured in minutes rather than hours.
 *
 * The reader tracks a consumed offset so it only ever scans the new slice, and
 * forces a reconnect once the buffer passes this cap. Restarting is cheap and
 * loses nothing: the device sends a full snapshot to every newly attached
 * listener (contracts/http/openapi.yaml `GET /events`), so state is re-derived
 * rather than carried across.
 */
const RESPONSE_BUFFER_CAP_BYTES = 256 * 1024;

/**
 * Parse one SSE record out of `text[start, end)`.
 *
 * Index-based rather than split-based because this is the log firehose: the
 * obvious `split('\n')` + `join` version allocates an array and a string per
 * line, plus a regex execution per data line, to skip one optional space.
 */
function parseRecord(
  text: string,
  start: number,
  end: number,
  handlers: EventStreamHandlers,
): void {
  let eventName = 'message';
  let data: string | null = null;
  let pos = start;
  while (pos < end) {
    let lineEnd = text.indexOf('\n', pos);
    if (lineEnd < 0 || lineEnd > end) {
      lineEnd = end;
    }
    if (text.startsWith('event:', pos)) {
      eventName = text.slice(pos + 6, lineEnd).trim();
    } else if (text.startsWith('data:', pos)) {
      // One leading space after the colon is part of the framing, not the data.
      const from = text.charCodeAt(pos + 5) === 32 ? pos + 6 : pos + 5;
      const line = text.slice(from, lineEnd);
      // The device emits exactly one data line per record (both StatusEvent and
      // LogStreamEvent are a single JSON object), so the multi-line join is the
      // rare path and does not deserve an array in the common one.
      data = data === null ? line : `${data}\n${line}`;
    }
    // Comment lines (':' prefix) are keep-alives; ignore.
    pos = lineEnd + 1;
  }
  if (data === null) {
    return;
  }
  if (eventName === 'status') {
    handlers.onStatus(data);
  } else if (eventName === 'log_stream') {
    handlers.onLog(data);
  }
  // Unknown event names are ignored, matching the rule the BLE reader already
  // applies to unknown tokens.
}

export function openEventStream(
  baseUrl: string,
  opts: { logs?: boolean },
  handlers: EventStreamHandlers,
): StreamHandle {
  const url = `${baseUrl}/events${opts.logs ? '?logs=1' : ''}`;

  let xhr: XMLHttpRequest | null = null;
  let closed = false;
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const open = () => {
    if (closed) {
      return;
    }
    // Consumed offset into responseText. Everything before it has been parsed;
    // everything after is either a complete record or a partial one still
    // arriving.
    let consumed = 0;
    const request = new XMLHttpRequest();
    xhr = request;

    // MUST be attached before send(): this is what flips RN into incremental
    // delivery. Without it the callback fires once, at the end of a stream that
    // never ends.
    request.addEventListener('readystatechange', () => {
      // Guard every delivery on the subscription still being open. abort()
      // stops the transport, but a chunk already dispatched can still reach this
      // callback — and delivering events for a stream the caller has torn down
      // resurrects listeners it believes it has removed.
      if (closed) {
        return;
      }
      if (request.readyState === 2 /* HEADERS_RECEIVED */) {
        resolveReady();
        return;
      }
      if (request.readyState !== 3 /* LOADING */ && request.readyState !== 4) {
        return;
      }
      const text = request.responseText;
      // Only whole records are safe to parse; a trailing partial stays buffered
      // for the next chunk. Walking forward from `consumed` scans only the new
      // slice and never materialises the records as an array.
      for (;;) {
        const boundary = text.indexOf('\n\n', consumed);
        if (boundary < 0) {
          break;
        }
        if (boundary > consumed) {
          parseRecord(text, consumed, boundary, handlers);
        }
        consumed = boundary + 2;
      }
      if (request.readyState === 4) {
        // The stream ended (device stopped, Wi-Fi went away, or the device
        // closed us because the listener cap was reached).
        handlers.onError();
        return;
      }
      if (text.length > RESPONSE_BUFFER_CAP_BYTES) {
        // See RESPONSE_BUFFER_CAP_BYTES. Reconnect rather than grow forever;
        // onError lets the caller apply its backoff and reopen.
        request.abort();
        handlers.onError();
      }
    });
    request.addEventListener('error', () => {
      if (!closed) {
        handlers.onError();
      }
    });

    request.open('GET', url);
    request.setRequestHeader('Accept', 'text/event-stream');
    request.send();
  };

  open();

  return {
    remove: () => {
      closed = true;
      xhr?.abort();
      xhr = null;
      resolveReady();
    },
    ready,
  };
}
