import * as ble from '@/services/ble';
import { openEventStream } from '@/services/sse';
import { HTTP_RETRY_DELAYS_MS } from '@/services/http-retry';
import { parseStatusToken } from '@/utils/status-token';

// The transport-agnostic device event client.
//
// Business code subscribes here and never handles a transport itself:
//
//   const off = clientFor(target).on('status', (raw) => ...);
//
// `status` is the BLE Status characteristic while Bluetooth is the active
// transport and the SSE `status` event while Wi-Fi is; `log_stream` is the
// matching pair for log lines. Both sides deliver the SAME canonical token
// string, so a subscriber runs one parser over either transport.
//
// The device keeps one radio up at a time, so there is never a question of
// merging two live streams — the client follows the device's transport rather
// than racing both.

type EventMap = {
  /** One raw canonical status token, e.g. `PHOTO:42`. Split with parseStatusToken. */
  status: string;
  /** One raw JSON log line, already reassembled and newline-free. */
  log_stream: string;
};

export type DeviceEventName = keyof EventMap;

/**
 * What the client needs to reach a device: its identity, where to find it over
 * HTTP, and which transport is active.
 *
 * Deliberately not the whole `Device`. The unsubscribe closure outlives the
 * subscription — `useLogStreaming` holds one for a whole streaming session — and
 * capturing a `Device` there pins a stale snapshot of every field on it.
 */
export type DeviceTarget = {
  id: string;
  ip?: string | null;
  onWifi: boolean;
};

export type BabyControlClient = {
  on<K extends DeviceEventName>(event: K, cb: (payload: EventMap[K]) => void): () => void;
};

type Listeners = {
  status: Set<(payload: string) => void>;
  log_stream: Set<(payload: string) => void>;
};

/** The stream shape currently open, so a change of shape can be detected. */
type OpenShape = { onWifi: boolean; wantsLogs: boolean };

type Session = {
  listeners: Listeners;
  close: (() => void) | null;
  shape: OpenShape | null;
  /** Deduplication window for the one event that legitimately arrives twice. */
  lastToken: string | null;
  lastTokenAtMs: number;
  retry: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
};

const sessions = new Map<string, Session>();

/**
 * How long a repeated token is treated as the same event.
 *
 * Scoped deliberately narrow. There is exactly ONE event that legitimately
 * arrives twice: during a `SWITCH:ble` the device emits `TRANSPORT:ble` on the
 * SSE stream and on the new BLE link, because `setActiveTransport` runs one line
 * before the HTTP server stops (see the firmware's Transport.cpp). A blanket
 * dedup would be wrong — the device deliberately repeats `NETWORKS:` three times
 * because a single notify is frequently lost after a scan, and `PONG` repeats
 * are meaningful liveness. The 15 s `TRANSPORT:` heartbeat is well outside this
 * window and is meant to get through.
 */
const SWITCH_DEDUP_WINDOW_MS = 2000;
const DEDUPLICATED_TOKENS = new Set(['TRANSPORT']);

function sessionFor(deviceId: string): Session {
  let session = sessions.get(deviceId);
  if (!session) {
    session = {
      listeners: { status: new Set(), log_stream: new Set() },
      close: null,
      shape: null,
      lastToken: null,
      lastTokenAtMs: 0,
      retry: 0,
      retryTimer: null,
    };
    sessions.set(deviceId, session);
  }
  return session;
}

function emitStatus(session: Session, raw: string): void {
  if (DEDUPLICATED_TOKENS.has(parseStatusToken(raw).token)) {
    const now = Date.now();
    if (session.lastToken === raw && now - session.lastTokenAtMs < SWITCH_DEDUP_WINDOW_MS) {
      return;
    }
    session.lastToken = raw;
    session.lastTokenAtMs = now;
  }
  // A delivered event is proof the stream works, so the reconnect ladder starts
  // from the bottom next time. Resetting it on open instead — as this did — left
  // the ladder permanently on its first rung.
  session.retry = 0;
  for (const cb of session.listeners.status) {
    cb(raw);
  }
}

function emitLog(session: Session, line: string): void {
  for (const cb of session.listeners.log_stream) {
    cb(line);
  }
}

function desiredShape(target: DeviceTarget, session: Session): OpenShape {
  return { onWifi: target.onWifi, wantsLogs: session.listeners.log_stream.size > 0 };
}

function openBle(target: DeviceTarget, session: Session, shape: OpenShape): void {
  // Status only. Log streaming over BLE needs the MTU floor check and the
  // START/STOP opcodes, which `useLogStreaming` owns — two owners for one
  // subscription is the thing to avoid, so this arm deliberately does not
  // subscribe to the BLE Log Stream characteristic.
  const statusSub = ble.subscribeStatusTokens(target.id, (raw) => emitStatus(session, raw));
  session.close = () => statusSub.remove();
  session.shape = shape;
}

function openSse(target: DeviceTarget, session: Session, shape: OpenShape): void {
  if (target.ip == null) {
    return;
  }
  const stream = openEventStream(
    `http://${target.ip}`,
    { logs: shape.wantsLogs },
    {
      onStatus: (json) => {
        // The envelope carries the canonical token verbatim; everything else in
        // it is precomputed convenience a subscriber does not need, because it
        // runs the same parser it runs on BLE.
        try {
          const event = JSON.parse(json) as { token?: unknown };
          if (typeof event.token === 'string') {
            emitStatus(session, event.token);
          }
        } catch {
          // Malformed payloads are ignored, matching the "ignore what you do
          // not recognise" rule that already governs unknown tokens.
        }
      },
      onLog: (json) => emitLog(session, json),
      onError: () => {
        // Tear the stream down before scheduling a reopen. On web the underlying
        // EventSource reconnects by itself, so merely forgetting the handle
        // leaves it running while reconcile() opens a SECOND one — listeners
        // then accumulate against a device that accepts two, and the survivors
        // deliver every event twice.
        closeTransport(session);
        scheduleReopen(target, session);
      },
    },
  );
  session.close = () => stream.remove();
  session.shape = shape;
}

function hasListeners(session: Session): boolean {
  return session.listeners.status.size > 0 || session.listeners.log_stream.size > 0;
}

function scheduleReopen(target: DeviceTarget, session: Session): void {
  if (session.retryTimer !== null || !hasListeners(session)) {
    return;
  }
  // Reuses the HTTP retry ladder rather than inventing a second one; the last
  // delay repeats for as long as the app keeps the subscription open.
  const delay =
    HTTP_RETRY_DELAYS_MS[Math.min(session.retry, HTTP_RETRY_DELAYS_MS.length - 1)] ?? 2000;
  session.retry += 1;
  session.retryTimer = setTimeout(() => {
    session.retryTimer = null;
    if (hasListeners(session) && session.close === null) {
      reconcile(target, session);
    }
  }, delay);
}

function closeTransport(session: Session): void {
  if (session.retryTimer !== null) {
    clearTimeout(session.retryTimer);
    session.retryTimer = null;
  }
  session.close?.();
  session.close = null;
  session.shape = null;
}

/**
 * Bring the open stream in line with what the listeners now want.
 *
 * One reconciler rather than an open hook and a close hook, because the shape is
 * a connect-time decision on both sides: the SSE log feed is opted into with a
 * query parameter, so gaining OR losing the last log listener has to reopen. The
 * asymmetric version leaked — leaving the log screen left `logs=1` running for
 * the rest of the Wi-Fi session.
 */
function reconcile(target: DeviceTarget, session: Session): void {
  if (!hasListeners(session)) {
    closeTransport(session);
    return;
  }
  const wanted = desiredShape(target, session);
  const open = session.shape;
  if (open !== null && open.onWifi === wanted.onWifi && open.wantsLogs === wanted.wantsLogs) {
    return;
  }
  closeTransport(session);
  if (wanted.onWifi) {
    openSse(target, session, wanted);
  } else {
    openBle(target, session, wanted);
  }
}

/**
 * The client for one device. Cheap to call repeatedly — the underlying
 * subscription is refcounted and shared, the way the Web Bluetooth Status fanout
 * already is, so several screens can listen without opening several streams.
 */
export function clientFor(target: DeviceTarget): BabyControlClient {
  return {
    on<K extends DeviceEventName>(event: K, cb: (payload: EventMap[K]) => void): () => void {
      const session = sessionFor(target.id);
      const set = session.listeners[event] as Set<(payload: EventMap[K]) => void>;
      set.add(cb);
      reconcile(target, session);

      const deviceId = target.id;
      return () => {
        set.delete(cb);
        const current = sessions.get(deviceId);
        if (current === undefined) {
          return;
        }
        if (!hasListeners(current)) {
          closeTransport(current);
          sessions.delete(deviceId);
          return;
        }
        reconcile(target, current);
      };
    },
  };
}

/**
 * Drop every stream for a device. Used when a device is forgotten or the link is
 * known to be gone, so a reconnect loop does not outlive what it was serving.
 */
export function closeClient(deviceId: string): void {
  const session = sessions.get(deviceId);
  if (session === undefined) {
    return;
  }
  closeTransport(session);
  sessions.delete(deviceId);
}
