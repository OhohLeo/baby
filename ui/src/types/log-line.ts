// Log-line reassembly for the BLE Log Stream characteristic.
//
// The on-wire contract (feature.md §2 + contracts/ble/gatt-profile.yaml Log
// Stream comment) guarantees exactly one complete UTF-8 '\n'-terminated JSON
// log line per notification, with no coalescing, and over-cap lines truncated +
// '\n'-terminated (lossy, never corrupt). The app MUST support a buffered line
// length of BLE_LOG_LINE_MAX (512 bytes).
//
// `parseLogLine` is the fast path for the one-line-per-notify contract;
// `LogLineReassembler` is the defensive path for the partial-fragment edge
// case (a future device that underflows a notification or splits a line across
// notifications). These are plain UTF-8 strings — NOT BleNotificationSchema
// tokens — so they live here, alongside ble-payloads.ts.

import { BLE_LOG_LINE_MAX } from '@/constants/ble';

// Fragment payload fallback (bytes) when the negotiated MTU is unknown. The
// contract caps an individual fragment at min(negotiated_MTU, 512) - 3; 247 is
// the classic BLE ATT_MTU=23...512 band default for unknown controllers.
export const BLE_LOG_FRAGMENT_MAX_DEFAULT = 247;

/**
 * Decode one Log Stream notification into a single log line. The contract
 * guarantees exactly one '\n'-terminated UTF-8 line per notification, so this
 * strips the trailing terminator and truncates at the cap (lossy, never
 * corrupt). A payload with no terminator is returned verbatim (capped).
 */
export function parseLogLine(payload: string, max: number = BLE_LOG_LINE_MAX): string {
  const line = payload.endsWith('\n') ? payload.slice(0, -1) : payload;
  return line.length > max ? line.slice(0, max) : line;
}

/**
 * Rolling UTF-8 line reassembler. Buffers incoming chunks up to `max` bytes and
 * emits one complete line each time a '\n' appears. A buffered line that
 * exceeds the cap is truncated and force-terminated so the buffer can never
 * grow unboundedly (lossy, never corrupt). Used by `subscribeLogStream`.
 */
export class LogLineReassembler {
  private buffer = '';

  constructor(private readonly max: number = BLE_LOG_LINE_MAX) {}

  /** Push a decoded chunk; returns the completed line, or `null` while buffering. */
  push(chunk: string): string | null {
    let next = this.buffer + chunk;
    if (next.length > this.max) {
      // Truncate at the cap and force-terminate to bound the buffer.
      next = `${next.slice(0, this.max)}\n`;
    }
    const idx = next.indexOf('\n');
    if (idx === -1) {
      this.buffer = next;
      return null;
    }
    const line = next.slice(0, idx);
    this.buffer = next.slice(idx + 1);
    return line;
  }

  /** Drop any buffered partial line (e.g. on teardown). */
  clear(): void {
    this.buffer = '';
  }

  /** The currently buffered (incomplete) bytes, if any. */
  get pending(): string {
    return this.buffer;
  }
}
