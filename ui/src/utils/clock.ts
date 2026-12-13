/**
 * The device clock: the one place the app's side of the clock contract lives.
 *
 * The phone is the authority on time. On every connection the app hands the
 * device its current UTC instant and UTC offset (`SET_CLOCK:<utc>,<utc_offset>`
 * over BLE, `POST /clock?utc=…&utc_offset=…` over Wi-Fi), and the device
 * reports what it knows back as `CLOCK:<csv>` / a `ClockState` JSON body. Both
 * transports read their values and their bounds from here, so they cannot
 * drift (contracts/ble/gatt-profile.yaml, contracts/http/openapi.yaml
 * `ClockState`).
 *
 * Everything here is pure so it can be unit-tested without a device.
 */

import type { PhotoMeta } from '@/types/photo';
import { parseCsvPairs } from '@/utils/status-token';

/** 2024-01-01T00:00:00Z. An earlier instant is implausible and rejected by the device. */
export const CLOCK_UTC_MIN = 1704067200;
/** 2037-12-31T23:59:59Z. The device keeps a 32-bit time, so nothing later. */
export const CLOCK_UTC_MAX = 2145916799;
/** Minutes EAST of UTC: the range real time zones use (UTC-12 .. UTC+14). */
export const CLOCK_OFFSET_MIN = -720;
export const CLOCK_OFFSET_MAX = 840;
/** Every real zone offset is a multiple of a quarter hour. */
export const CLOCK_OFFSET_STEP = 15;

/**
 * What the device knows about wall-clock time. `set: false` means it does NOT
 * know the time, and then `utc` / `utc_offset` are absent, never defaulted.
 */
export type ClockState =
  | { set: false }
  | {
      set: true;
      /** The device's current instant, UTC, in whole seconds since the epoch. */
      utc: number;
      /** Minutes EAST of UTC, as last handed over by the app. */
      utc_offset: number;
    };

/** The two values a set carries, already within the contract's bounds. */
type ClockPayload = { utc: number; utc_offset: number };

export function isClockUtc(value: number): boolean {
  return Number.isInteger(value) && value >= CLOCK_UTC_MIN && value <= CLOCK_UTC_MAX;
}

export function isClockOffset(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= CLOCK_OFFSET_MIN &&
    value <= CLOCK_OFFSET_MAX &&
    value % CLOCK_OFFSET_STEP === 0
  );
}

/**
 * The phone's clock, in the contract's units, or `null` when it must not be
 * sent.
 *
 * `getTimezoneOffset()` returns UTC − local in minutes (Paris in winter is
 * `-60`), the opposite sign of the contract's "minutes east" (`+60`), hence the
 * negation. `|| 0` folds the `-0` that negating a zero offset produces, so the
 * BLE string never reads `-0`.
 *
 * A phone clock outside the contract's range (a dead RTC reporting 1970, a
 * clock wound past 2037), or an offset the contract does not allow, is not
 * sent at all: the device would reject it anyway, and the next connection
 * tries again.
 */
export function currentClockPayload(now: Date = new Date()): ClockPayload | null {
  const utc = Math.floor(now.getTime() / 1000);
  const utcOffset = -now.getTimezoneOffset() || 0;
  if (!isClockUtc(utc) || !isClockOffset(utcOffset)) return null;
  return { utc, utc_offset: utcOffset };
}

/**
 * Strict decimal integer: an optional sign, then digits, nothing else.
 * `Number('')`, `Number(' ')` and `Number('0x10')` would all read as numbers;
 * none of them is one on this wire.
 */
function toWireInt(value: string | undefined): number | null {
  if (value === undefined || !/^[+-]?\d+$/.test(value)) return null;
  return Number(value);
}

/**
 * Parse a `CLOCK:<csv>` payload, or the csv body on its own.
 *
 * Returns `{ set: false }` for `set=0`, the full state for `set=1` with both a
 * `utc` and a `utc_offset` within the contract's bounds, and `null` for
 * anything else — a `set=1` missing a number is a malformed token, and showing
 * half of it would claim a time the device never reported. Key order is not
 * guaranteed and unknown keys are ignored, as the contract requires.
 */
export function parseClockToken(payload: string): ClockState | null {
  const body = payload.startsWith('CLOCK:') ? payload.slice('CLOCK:'.length) : payload;
  const fields = parseCsvPairs(body);
  const set = fields.get('set');
  if (set === '0') return { set: false };
  if (set !== '1') return null;

  const utc = toWireInt(fields.get('utc'));
  const utcOffset = toWireInt(fields.get('utc_offset'));
  if (utc === null || utcOffset === null || !isClockUtc(utc) || !isClockOffset(utcOffset)) {
    return null;
  }
  // `|| 0`: a device writing `utc_offset=-0` still means UTC.
  return { set: true, utc, utc_offset: utcOffset || 0 };
}

/**
 * The instant a photo is presented under, in epoch ms: the device's capture
 * time when it reported one, otherwise the phone's first sighting
 * (`firstSeenTs`), otherwise `undefined`.
 *
 * An explicit `!== undefined` check rather than `taken_at * 1000 ?? …`, which
 * yields `NaN` for an absent value and never reaches the fallback.
 */
export function photoInstantMs(
  photo: Pick<PhotoMeta, 'id' | 'taken_at'>,
  firstSeenTs: Record<number, number>,
): number | undefined {
  if (photo.taken_at !== undefined) return photo.taken_at * 1000;
  return firstSeenTs[photo.id];
}
