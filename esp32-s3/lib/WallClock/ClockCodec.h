#pragma once

#include <cstddef>
#include <cstdint>

// The device-clock vocabulary and the EXIF capture-time stamp, in ONE place.
//
// PURE: no Arduino time, no libc time functions, no I/O. Both transports
// (BLE `SET_CLOCK:` / `CLOCK:<csv>`, HTTP `/clock`) validate through the same
// functions, so they cannot disagree on what is plausible, and every result is
// identical on the host and on the device.
//
// Instants are `uint32_t` seconds since the Unix epoch, UTC. `0` means "no
// instant" everywhere and can never collide with a real value, because
// cfg::CLOCK_UTC_MIN is far above it. Offsets are `int16_t` minutes EAST of
// UTC.
//
// Every parse is strict: anything outside the contract grammar is rejected,
// never coerced, and an out-param is only written on success.
namespace clockCodec {

// Calendar fields. `weekday` is 0 = Sunday .. 6 = Saturday (the PCF85063A's
// convention too); it is filled by toCivil() and IGNORED by fromCivil().
struct Civil {
    uint16_t year;
    uint8_t month;  // 1..12
    uint8_t day;    // 1..31
    uint8_t hour;   // 0..23
    uint8_t minute;
    uint8_t second;
    uint8_t weekday;
};

// Exact size of the segment buildExifApp1() writes, marker included.
constexpr size_t EXIF_APP1_SIZE = 106;
// "YYYY:MM:DD HH:MM:SS" + NUL, and "+HH:MM" + NUL.
constexpr size_t EXIF_DATETIME_LEN = 20;
constexpr size_t EXIF_OFFSET_LEN = 7;

// cfg::CLOCK_UTC_MIN <= utc <= cfg::CLOCK_UTC_MAX.
auto validUtc(uint32_t utc) -> bool;
// cfg::CLOCK_OFFSET_MIN <= off <= cfg::CLOCK_OFFSET_MAX and a multiple of 15.
auto validOffset(int32_t off) -> bool;

// 1..10 ASCII digits, nothing else (no sign, no whitespace), within validUtc.
auto parseUtc(const char* s, uint32_t& out) -> bool;
// Optional '+' or '-', then 1..3 ASCII digits, within validOffset.
auto parseOffset(const char* s, int16_t& out) -> bool;
// `<utc>,<utc_offset>`, split on the FIRST ','. Both fields required; an extra
// `,x` lands in the offset field and fails it.
auto parseSetClockArgs(const char* remainder, uint32_t& utc, int16_t& off) -> bool;

// `set=1,utc=<u>,utc_offset=<o>` when known with valid values, else `set=0`
// (the device never reports a time it does not know). Returns the length, or 0
// when the result would not fit — never a truncated csv.
auto formatClockCsv(bool known, uint32_t utc, int16_t off, char* buf, size_t n) -> size_t;

// Howard Hinnant's civil_from_days / days_from_civil on 32-bit days.
void toCivil(uint32_t epoch, Civil& out);
// 0 when a field is out of range (month 13, Feb 30, 24:00, ...) or the instant
// does not fit in uint32_t.
auto fromCivil(const Civil& c) -> uint32_t;

// EXIF field renderers, exposed for logging and for the tests. `local` is the
// instant ALREADY shifted by the offset. `out` must hold EXIF_DATETIME_LEN /
// EXIF_OFFSET_LEN bytes; false when it does not or the offset is invalid.
auto formatExifDateTime(uint32_t local, char* out, size_t n) -> bool;
auto formatExifOffset(int16_t off, char* out, size_t n) -> bool;

// Build the APP1 segment (marker FF E1 included), big-endian TIFF:
//   IFD0     ExifIFDPointer
//   Exif IFD ExifVersion "0231", DateTimeOriginal (local time, utc + off),
//            OffsetTimeOriginal (+HH:MM)
// Returns EXIF_APP1_SIZE, or 0 when utc/off are invalid or `n` is too small.
auto buildExifApp1(uint32_t utc, int16_t off, uint8_t* out, size_t n) -> size_t;

// Recover the capture instant from the head of a JPEG. Walks the marker chain
// from SOI, skipping segments by their length and stopping at SOS/SOF/EOI or a
// truncated segment; on an `Exif\0\0` APP1 parses the TIFF generically (II or
// MM) and returns DateTimeOriginal - OffsetTimeOriginal. False — "absent" —
// for a missing tag, a malformed field, any out-of-bounds offset or a result
// outside validUtc. Never a partial result.
auto findExifTakenAt(const uint8_t* buf, size_t len, uint32_t& outUtc) -> bool;

// Where the APP1 goes: 2 (right after SOI), or past an APP0/JFIF that directly
// follows SOI. 0 when the buffer is not a JPEG (or its APP0 is truncated) —
// the caller then writes the frame without EXIF.
auto exifInsertOffset(const uint8_t* jpeg, size_t len) -> size_t;

}  // namespace clockCodec
