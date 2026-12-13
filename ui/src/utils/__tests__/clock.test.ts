import {
  CLOCK_UTC_MAX,
  CLOCK_UTC_MIN,
  currentClockPayload,
  isClockOffset,
  isClockUtc,
  parseClockToken,
  photoInstantMs,
} from '@/utils/clock';

// Every bound below is the contract's, verbatim: utc 1704067200..2145916799,
// utc_offset -720..840 in multiples of 15 (contracts/http/openapi.yaml
// `POST /clock`, `ClockState`; contracts/ble/gatt-profile.yaml `SET_CLOCK:` /
// `CLOCK:<csv>`).

/** A Date whose instant is `ms` and whose `getTimezoneOffset()` is `tzOffset`. */
function dateAt(ms: number, tzOffset: number): Date {
  const d = new Date(ms);
  jest.spyOn(d, 'getTimezoneOffset').mockReturnValue(tzOffset);
  return d;
}

const T = 1765625400; // 2025-12-13T11:30:00Z, the contract's example

describe('clock bounds', () => {
  it('pins the contract range', () => {
    expect(CLOCK_UTC_MIN).toBe(1704067200);
    expect(CLOCK_UTC_MAX).toBe(2145916799);
    expect(new Date(CLOCK_UTC_MIN * 1000).toISOString()).toBe('2024-01-01T00:00:00.000Z');
    expect(new Date(CLOCK_UTC_MAX * 1000).toISOString()).toBe('2037-12-31T23:59:59.000Z');
  });

  it('isClockUtc is inclusive at both ends, exclusive one second past', () => {
    expect(isClockUtc(CLOCK_UTC_MIN)).toBe(true);
    expect(isClockUtc(CLOCK_UTC_MAX)).toBe(true);
    expect(isClockUtc(CLOCK_UTC_MIN - 1)).toBe(false);
    expect(isClockUtc(CLOCK_UTC_MAX + 1)).toBe(false);
    expect(isClockUtc(T + 0.5)).toBe(false);
    expect(isClockUtc(NaN)).toBe(false);
  });

  it('isClockOffset accepts -720..840 in steps of 15 only', () => {
    for (const ok of [-720, -300, 0, 60, 330, 345, 840]) expect(isClockOffset(ok)).toBe(true);
    for (const bad of [-735, 855, -721, 841, 1, 59, 61, 7.5, NaN]) {
      expect(isClockOffset(bad)).toBe(false);
    }
  });
});

describe('currentClockPayload', () => {
  afterEach(() => jest.restoreAllMocks());

  it('inverts getTimezoneOffset into minutes EAST of UTC', () => {
    // Paris in winter: getTimezoneOffset() is UTC - local = -60 → +60 east.
    expect(currentClockPayload(dateAt(T * 1000, -60))).toEqual({ utc: T, utc_offset: 60 });
    // New York in winter: +300 → -300.
    expect(currentClockPayload(dateAt(T * 1000, 300))).toEqual({ utc: T, utc_offset: -300 });
    // India: -330 → +330, a half-hour zone.
    expect(currentClockPayload(dateAt(T * 1000, -330))?.utc_offset).toBe(330);
    // Kiritimati and Baker Island, the extremes.
    expect(currentClockPayload(dateAt(T * 1000, -840))?.utc_offset).toBe(840);
    expect(currentClockPayload(dateAt(T * 1000, 720))?.utc_offset).toBe(-720);
  });

  it('never produces -0 for UTC', () => {
    const fromZero = currentClockPayload(dateAt(T * 1000, 0));
    const fromNegZero = currentClockPayload(dateAt(T * 1000, -0));
    expect(Object.is(fromZero?.utc_offset, 0)).toBe(true);
    expect(Object.is(fromNegZero?.utc_offset, 0)).toBe(true);
    expect(String(fromZero?.utc_offset)).toBe('0');
  });

  it('floors to whole seconds, never rounds up', () => {
    expect(currentClockPayload(dateAt(T * 1000 + 999, 0))?.utc).toBe(T);
    expect(currentClockPayload(dateAt(T * 1000, 0))?.utc).toBe(T);
  });

  it('sends the range bounds themselves', () => {
    expect(currentClockPayload(dateAt(CLOCK_UTC_MIN * 1000, 0))?.utc).toBe(CLOCK_UTC_MIN);
    expect(currentClockPayload(dateAt(CLOCK_UTC_MAX * 1000 + 999, 0))?.utc).toBe(CLOCK_UTC_MAX);
  });

  it('returns null for a phone clock one second outside the range', () => {
    expect(currentClockPayload(dateAt((CLOCK_UTC_MIN - 1) * 1000, 0))).toBeNull();
    // 1 ms before the min floors to min - 1.
    expect(currentClockPayload(dateAt(CLOCK_UTC_MIN * 1000 - 1, 0))).toBeNull();
    expect(currentClockPayload(dateAt((CLOCK_UTC_MAX + 1) * 1000, 0))).toBeNull();
    expect(currentClockPayload(dateAt(0, 0))).toBeNull(); // a dead RTC reading 1970
  });

  it('returns null for an invalid Date', () => {
    expect(currentClockPayload(new Date(NaN))).toBeNull();
  });

  it('returns null for an offset the contract does not allow', () => {
    // Historical local mean time, e.g. Paris LMT (-9:21) — never sent.
    expect(currentClockPayload(dateAt(T * 1000, -9))).toBeNull();
    expect(currentClockPayload(dateAt(T * 1000, -855))).toBeNull();
    expect(currentClockPayload(dateAt(T * 1000, 735))).toBeNull();
  });

  it('defaults to now', () => {
    const spy = jest.spyOn(Date, 'now');
    const payload = currentClockPayload();
    expect(payload).not.toBeNull();
    expect(Math.abs((payload?.utc ?? 0) - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(1);
    spy.mockRestore();
  });
});

describe('parseClockToken', () => {
  it('parses a set clock, prefix and all', () => {
    expect(parseClockToken('CLOCK:set=1,utc=1765625400,utc_offset=60')).toEqual({
      set: true,
      utc: 1765625400,
      utc_offset: 60,
    });
  });

  it('parses an unset clock', () => {
    expect(parseClockToken('CLOCK:set=0')).toEqual({ set: false });
  });

  it('accepts the csv body without the prefix', () => {
    expect(parseClockToken('set=0')).toEqual({ set: false });
    expect(parseClockToken('set=1,utc=1765625400,utc_offset=-300')).toEqual({
      set: true,
      utc: 1765625400,
      utc_offset: -300,
    });
  });

  it('does not care about key order', () => {
    expect(parseClockToken('CLOCK:utc_offset=330,utc=1765625400,set=1')).toEqual({
      set: true,
      utc: 1765625400,
      utc_offset: 330,
    });
  });

  it('ignores keys it does not know', () => {
    expect(parseClockToken('CLOCK:set=1,rtc=ds3231,utc=1765625400,utc_offset=60,x=')).toEqual({
      set: true,
      utc: 1765625400,
      utc_offset: 60,
    });
    expect(parseClockToken('CLOCK:source=none,set=0')).toEqual({ set: false });
  });

  it('reads set=0 as unset even if numbers are (wrongly) present', () => {
    expect(parseClockToken('CLOCK:set=0,utc=1765625400,utc_offset=60')).toEqual({ set: false });
  });

  it('rejects set=1 without both numbers', () => {
    expect(parseClockToken('CLOCK:set=1')).toBeNull();
    expect(parseClockToken('CLOCK:set=1,utc_offset=60')).toBeNull();
    expect(parseClockToken('CLOCK:set=1,utc=1765625400')).toBeNull();
    expect(parseClockToken('CLOCK:set=1,utc=,utc_offset=60')).toBeNull();
  });

  it('rejects a missing or unknown set value', () => {
    expect(parseClockToken('CLOCK:utc=1765625400,utc_offset=60')).toBeNull();
    for (const set of ['', 'true', 'false', '2', '01', ' 1', 'yes']) {
      expect(parseClockToken(`CLOCK:set=${set},utc=1765625400,utc_offset=60`)).toBeNull();
    }
  });

  it('rejects non-decimal numbers rather than coercing them', () => {
    for (const utc of ['0x6939', '1.7e9', '1765625400.5', ' 1765625400', 'abc', 'NaN']) {
      expect(parseClockToken(`CLOCK:set=1,utc=${utc},utc_offset=60`)).toBeNull();
    }
    for (const off of ['60.0', '1e2', ' 60', '--60', 'Infinity']) {
      expect(parseClockToken(`CLOCK:set=1,utc=1765625400,utc_offset=${off}`)).toBeNull();
    }
  });

  it('applies the utc range, inclusive, rejecting ±1 outside', () => {
    expect(parseClockToken(`set=1,utc=${CLOCK_UTC_MIN},utc_offset=0`)).not.toBeNull();
    expect(parseClockToken(`set=1,utc=${CLOCK_UTC_MAX},utc_offset=0`)).not.toBeNull();
    expect(parseClockToken(`set=1,utc=${CLOCK_UTC_MIN - 1},utc_offset=0`)).toBeNull();
    expect(parseClockToken(`set=1,utc=${CLOCK_UTC_MAX + 1},utc_offset=0`)).toBeNull();
    expect(parseClockToken('set=1,utc=-1765625400,utc_offset=0')).toBeNull();
  });

  it('applies the offset range and step', () => {
    expect(parseClockToken('set=1,utc=1765625400,utc_offset=-720')).not.toBeNull();
    expect(parseClockToken('set=1,utc=1765625400,utc_offset=840')).not.toBeNull();
    expect(parseClockToken('set=1,utc=1765625400,utc_offset=+60')).toEqual({
      set: true,
      utc: 1765625400,
      utc_offset: 60,
    });
    expect(parseClockToken('set=1,utc=1765625400,utc_offset=-735')).toBeNull();
    expect(parseClockToken('set=1,utc=1765625400,utc_offset=855')).toBeNull();
    expect(parseClockToken('set=1,utc=1765625400,utc_offset=61')).toBeNull();
  });

  it('folds utc_offset=-0 to 0', () => {
    const state = parseClockToken('set=1,utc=1765625400,utc_offset=-0');
    expect(state?.set && Object.is(state.utc_offset, 0)).toBe(true);
  });

  it('rejects garbage', () => {
    for (const raw of [
      '',
      'CLOCK:',
      'CLOCK',
      'CLOCK:garbage',
      'CLOCK:,,,',
      'CLOCK:=1',
      'CAM:set=0',
    ]) {
      expect(parseClockToken(raw)).toBeNull();
    }
  });
});

describe('photoInstantMs', () => {
  it('prefers taken_at, converted from seconds to ms', () => {
    expect(photoInstantMs({ id: 1, taken_at: 1765622220 }, { 1: 5 })).toBe(1765622220000);
  });

  it('falls back to firstSeenTs when taken_at is absent', () => {
    expect(photoInstantMs({ id: 1 }, { 1: 1757000000000 })).toBe(1757000000000);
    expect(photoInstantMs({ id: 1, taken_at: undefined }, { 1: 42 })).toBe(42);
  });

  it('never yields NaN for an absent taken_at', () => {
    expect(photoInstantMs({ id: 1 }, { 1: 42 })).not.toBeNaN();
  });

  it('is undefined when neither exists', () => {
    expect(photoInstantMs({ id: 9 }, { 1: 42 })).toBeUndefined();
  });

  it('reads firstSeenTs keys that went through JSON as strings', () => {
    const roundTripped = JSON.parse(JSON.stringify({ 7: 99 })) as Record<number, number>;
    expect(photoInstantMs({ id: 7 }, roundTripped)).toBe(99);
  });
});
