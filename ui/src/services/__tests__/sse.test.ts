import { openEventStream } from '@/services/sse';
import type { EventStreamHandlers } from '@/services/sse-types';

// The native SSE reader runs on React Native's INCREMENTAL XMLHttpRequest —
// `responseText` grows chunk by chunk and a `readystatechange` listener is what
// enables that mode (RN's Libraries/Network/XMLHttpRequest.js). This fake
// reproduces that shape so the reader can be exercised without a device.
//
// It also reproduces the trap: RN never truncates `responseText`, so the buffer
// grows for the life of the stream.

type Listener = () => void;

class FakeXhr {
  static instances: FakeXhr[] = [];

  readyState = 0;
  responseText = '';
  aborted = false;
  url = '';
  private listeners: Record<string, Listener[]> = {};

  constructor() {
    FakeXhr.instances.push(this);
  }

  addEventListener(type: string, cb: Listener): void {
    (this.listeners[type] ??= []).push(cb);
  }

  open(_method: string, url: string): void {
    this.url = url;
  }

  setRequestHeader(): void {}

  send(): void {
    this.readyState = 2;
    this.fire('readystatechange');
  }

  abort(): void {
    this.aborted = true;
  }

  /** Deliver one incremental chunk, exactly as __didReceiveIncrementalData does. */
  push(chunk: string): void {
    this.responseText += chunk;
    this.readyState = 3;
    this.fire('readystatechange');
  }

  end(): void {
    this.readyState = 4;
    this.fire('readystatechange');
  }

  private fire(type: string): void {
    for (const cb of this.listeners[type] ?? []) {
      cb();
    }
  }
}

function makeHandlers(): {
  handlers: EventStreamHandlers;
  status: string[];
  logs: string[];
  errors: number;
} {
  const status: string[] = [];
  const logs: string[] = [];
  const state = { errors: 0 };
  return {
    status,
    logs,
    get errors() {
      return state.errors;
    },
    handlers: {
      onStatus: (json) => status.push(json),
      onLog: (json) => logs.push(json),
      onError: () => {
        state.errors += 1;
      },
    },
  };
}

describe('openEventStream (native, incremental XHR)', () => {
  const originalXhr = globalThis.XMLHttpRequest;

  beforeEach(() => {
    FakeXhr.instances = [];
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr;
  });

  afterEach(() => {
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = originalXhr;
  });

  it('opts into the log feed with a query parameter', () => {
    // There is no HTTP parity for the BLE Log Control opcodes, so `?logs=1` at
    // connect IS the opt-in.
    openEventStream('http://d', { logs: true }, makeHandlers().handlers);
    expect(FakeXhr.instances[0]?.url).toBe('http://d/events?logs=1');

    openEventStream('http://d', {}, makeHandlers().handlers);
    expect(FakeXhr.instances[1]?.url).toBe('http://d/events');
  });

  it('dispatches by event name and ignores unknown ones', () => {
    const h = makeHandlers();
    openEventStream('http://d', { logs: true }, h.handlers);
    const xhr = FakeXhr.instances[0]!;
    xhr.push('event: status\ndata: {"token":"PONG"}\n\n');
    xhr.push('event: log_stream\ndata: {"msg":"hi"}\n\n');
    xhr.push('event: something_new\ndata: {"x":1}\n\n');
    expect(h.status).toEqual(['{"token":"PONG"}']);
    expect(h.logs).toEqual(['{"msg":"hi"}']);
  });

  it('holds a record split across two chunks until it is complete', () => {
    // The single most likely real-world framing case, and the one a naive
    // "parse whatever arrived" reader gets wrong.
    const h = makeHandlers();
    openEventStream('http://d', {}, h.handlers);
    const xhr = FakeXhr.instances[0]!;
    xhr.push('event: status\ndata: {"tok');
    expect(h.status).toEqual([]);
    xhr.push('en":"PHOTO:42"}\n\n');
    expect(h.status).toEqual(['{"token":"PHOTO:42"}']);
  });

  it('delivers two records arriving in one chunk', () => {
    const h = makeHandlers();
    openEventStream('http://d', {}, h.handlers);
    FakeXhr.instances[0]!.push(
      'event: status\ndata: {"token":"A"}\n\nevent: status\ndata: {"token":"B"}\n\n',
    );
    expect(h.status).toEqual(['{"token":"A"}', '{"token":"B"}']);
  });

  it('reports the stream ending so the caller can reconnect', () => {
    const h = makeHandlers();
    openEventStream('http://d', {}, h.handlers);
    FakeXhr.instances[0]!.end();
    expect(h.errors).toBe(1);
  });

  it('aborts once responseText passes the cap, without re-delivering lines', () => {
    // RN appends forever, so an unbounded stream leaks. Reconnecting is safe
    // because the device re-sends a full snapshot to every new listener.
    const h = makeHandlers();
    openEventStream('http://d', { logs: true }, h.handlers);
    const xhr = FakeXhr.instances[0]!;
    xhr.push('event: status\ndata: {"token":"FIRST"}\n\n');
    xhr.push(`event: log_stream\ndata: ${'x'.repeat(300 * 1024)}\n\n`);
    expect(xhr.aborted).toBe(true);
    expect(h.errors).toBe(1);
    // Delivered once each, not replayed from the start of the buffer.
    expect(h.status).toEqual(['{"token":"FIRST"}']);
    expect(h.logs).toHaveLength(1);
  });

  it('stops delivering after remove()', () => {
    const h = makeHandlers();
    const sub = openEventStream('http://d', {}, h.handlers);
    const xhr = FakeXhr.instances[0]!;
    sub.remove();
    expect(xhr.aborted).toBe(true);
    xhr.push('event: status\ndata: {"token":"LATE"}\n\n');
    expect(h.status).toEqual([]);
  });
});
