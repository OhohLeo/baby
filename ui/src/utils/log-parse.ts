/**
 * Bunyan log-line parsing for the device log stream.
 *
 * The firmware Logger emits one JSON object per line (see
 * `esp32-s3/lib/Logger/Logger.cpp`):
 *
 *   {"name":"esp32","hostname":"esp32-s3","pid":1,"level":30,"tag":"WIFI",
 *    "msg":"connected to HomeWiFi","time":123456,"v":0}
 *
 * Three things about real device output that this module exists to absorb:
 *
 *  - **`time` is `millis()` uptime, not a wall clock.** It is milliseconds since
 *    the device booted and resets on every deep-sleep wake, so it must never be
 *    handed to `new Date()` — "Jan 1 1970 00:02:03" would be a confident lie.
 *  - **A shorter variant exists.** Recursion-safe paths inside the Logger emit
 *    without `name`/`hostname`/`pid`, and sometimes without `v`, so only the
 *    fields a reader actually needs are treated as required.
 *  - **Lines can arrive truncated.** The BLE framing contract is explicitly
 *    lossy-but-never-corrupt: an over-long line is cut and still terminated. A
 *    line that fails to parse is KEPT as raw text rather than dropped — a
 *    truncated log line still carries information, and silently discarding it
 *    would hide exactly the noisy incident someone turned streaming on to see.
 */

/** Bunyan levels as the firmware's `LogLevel` enum defines them. */
export const LOG_LEVEL = {
  TRACE: 10,
  DEBUG: 20,
  INFO: 30,
  WARN: 40,
  ERROR: 50,
  FATAL: 60,
} as const;

export type ParsedLogLine = {
  /** Stable list key. Monotonic per app session; never derived from content. */
  id: string;
  /** Bunyan level, when the line parsed. */
  level?: number;
  /** Logger tag / subsystem (`WIFI`, `BLE`, `SYS`, …). */
  tag?: string;
  /** The message, or the whole raw line when it could not be parsed. */
  msg: string;
  /** Device uptime in ms at emit time. NOT a timestamp — see the module note. */
  uptimeMs?: number;
  /**
   * Wall-clock ms when the APP received this line.
   *
   * The only real date a log line has. The device's own `time` field is uptime
   * since boot — it cannot say what day it is, and the firmware has no clock to
   * ask. Arrival time is a good approximation: BLE notifications are delivered
   * as they are emitted, so the error is the flush interval, not the age of the
   * session. Used to group the log page by minute; never exported (the NDJSON
   * carries `raw`, exactly what came off the wire).
   */
  receivedAt: number;
  /** Exactly what came off the wire, for export. */
  raw: string;
  /** False when the line could not be parsed and `msg` is the raw text. */
  parsed: boolean;
};

let nextId = 0;

/** `123456` → `"2m 03.456s"`. Uptime, deliberately never formatted as a date. */
export function formatUptime(uptimeMs: number): string {
  const totalSeconds = Math.floor(uptimeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const millis = uptimeMs % 1000;
  const secondsPart = `${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}s`;
  return minutes > 0 ? `${minutes}m ${secondsPart}` : secondsPart;
}

/** Human-readable name for a bunyan level, for the row's tag chip. */
export function levelName(level: number | undefined): string {
  switch (level) {
    case LOG_LEVEL.TRACE:
      return 'TRACE';
    case LOG_LEVEL.DEBUG:
      return 'DEBUG';
    case LOG_LEVEL.INFO:
      return 'INFO';
    case LOG_LEVEL.WARN:
      return 'WARN';
    case LOG_LEVEL.ERROR:
      return 'ERROR';
    case LOG_LEVEL.FATAL:
      return 'FATAL';
    default:
      return '—';
  }
}

/**
 * Parse one wire line. Never throws and never returns null: an unparseable line
 * comes back with `parsed: false` and the raw text as its message.
 */
export function parseLogLine(raw: string): ParsedLogLine {
  const id = `log-${(nextId += 1)}`;
  // Stamped once, here, so every line in one flush batch shares an arrival time
  // and cannot straddle a minute boundary that the device never crossed.
  const receivedAt = Date.now();
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { id, msg: raw, raw, receivedAt, parsed: false };
  }

  let record: unknown;
  try {
    record = JSON.parse(trimmed);
  } catch {
    return { id, msg: trimmed, raw, receivedAt, parsed: false };
  }
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    return { id, msg: trimmed, raw, receivedAt, parsed: false };
  }

  const fields = record as Record<string, unknown>;
  const msg = fields['msg'];
  if (typeof msg !== 'string') {
    // Valid JSON but not a log record — keep it visible rather than inventing
    // a message for it.
    return { id, msg: trimmed, raw, receivedAt, parsed: false };
  }

  return {
    id,
    level: typeof fields['level'] === 'number' ? fields['level'] : undefined,
    tag: typeof fields['tag'] === 'string' ? fields['tag'] : undefined,
    msg,
    uptimeMs: typeof fields['time'] === 'number' ? fields['time'] : undefined,
    receivedAt,
    raw,
    parsed: true,
  };
}

/** Export payload: NDJSON of exactly what the device sent, one line each. */
export function toNdjson(lines: ParsedLogLine[]): string {
  return lines.map((line) => line.raw.trim()).join('\n');
}
