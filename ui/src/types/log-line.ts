// Log-line reassembly for the BLE Log Stream characteristic.
//
// The on-wire contract (feature.md §2 + contracts/ble/gatt-profile.yaml Log
// Stream comment) guarantees exactly one complete UTF-8 '\n'-terminated JSON
// log line per notification, with no coalescing, and over-cap lines truncated +
// '\n'-terminated (lossy, never corrupt). The app MUST support a buffered line
// length of BLE_LOG_LINE_MAX (512 bytes).
//
// `LogLineReassembler` is the single decode path for both transports (native
// ble-plx base64 payloads and Web Bluetooth DataViews): it takes raw BYTES, so
// the 512 cap is applied in bytes as the contract specifies, and multibyte
// UTF-8 survives a line split across notifications. Decoding per-transport
// (e.g. native's `atob`, which yields Latin-1 code units) would corrupt any
// non-ASCII log content. Log lines are plain UTF-8 strings, not structured BLE
// status tokens, so they get their own module here.

import { BLE_LOG_LINE_MAX } from '@/constants/ble';

const NEWLINE = 0x0a;
const EMPTY = new Uint8Array(0);

function concat(head: Uint8Array, tail: Uint8Array): Uint8Array {
  if (head.length === 0) {
    return tail.slice();
  }
  const out = new Uint8Array(head.length + tail.length);
  out.set(head, 0);
  out.set(tail, head.length);
  return out;
}

/**
 * Rolling UTF-8 line reassembler. Buffers incoming byte chunks and emits every
 * complete line each time one or more '\n' terminators arrive — a notification
 * carrying two lines yields both, so nothing is stranded in the buffer waiting
 * for the next notification.
 *
 * A line that reaches `max` bytes with no terminator is emitted truncated and
 * the remainder is discarded up to the next '\n', so the buffer stays bounded
 * and the tail of an over-long line can never masquerade as a fresh line
 * (lossy, never corrupt).
 */
export class LogLineReassembler {
  private buffer: Uint8Array = EMPTY;

  /** True while dropping the tail of an over-cap line, up to its terminator. */
  private discarding = false;

  constructor(private readonly max: number = BLE_LOG_LINE_MAX) {}

  /** Push a raw notification payload; returns every line it completed. */
  push(chunk: Uint8Array): string[] {
    const lines: string[] = [];
    let start = 0;

    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] !== NEWLINE) {
        continue;
      }
      if (this.discarding) {
        // Terminator of an over-cap line whose head was already emitted.
        this.discarding = false;
      } else {
        lines.push(decodeLine(concat(this.buffer, chunk.subarray(start, i))));
      }
      this.buffer = EMPTY;
      start = i + 1;
    }

    const rest = chunk.subarray(start);
    if (rest.length > 0 && !this.discarding) {
      this.buffer = concat(this.buffer, rest);
      if (this.buffer.length > this.max) {
        lines.push(decodeLine(this.buffer.subarray(0, this.max)));
        this.buffer = EMPTY;
        this.discarding = true;
      }
    }

    return lines;
  }

  /** Drop any buffered partial line (e.g. on teardown). */
  clear(): void {
    this.buffer = EMPTY;
    this.discarding = false;
  }

  /** Number of buffered (incomplete) bytes. */
  get pendingBytes(): number {
    return this.buffer.length;
  }
}

// A '\n' can never fall inside a multibyte UTF-8 sequence (continuation bytes
// are all >= 0x80), so each complete line decodes independently.
function decodeLine(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
