#include "ClockCodec.h"

#include <cstdio>
#include <cstring>

#include "Config.h"

namespace {

constexpr uint32_t kSecondsPerDay = 86400;
constexpr uint8_t kExifHeader[6] = {'E', 'x', 'i', 'f', 0, 0};

// TIFF tags and types used by the stamp (Exif 2.31).
constexpr uint16_t kTagExifIfdPointer = 0x8769;
constexpr uint16_t kTagExifVersion = 0x9000;
constexpr uint16_t kTagDateTimeOriginal = 0x9003;
constexpr uint16_t kTagOffsetTimeOriginal = 0x9011;
constexpr uint16_t kTypeAscii = 2;
constexpr uint16_t kTypeLong = 4;
constexpr uint16_t kTypeUndefined = 7;
constexpr uint16_t kTypeIfd = 13;

// Layout of the segment buildExifApp1() writes, relative to the TIFF header.
constexpr size_t kTiffStart = 10;  // FF E1 <len16> "Exif\0\0"
constexpr uint32_t kIfd0At = 8;
constexpr uint32_t kExifIfdAt = 26;
constexpr uint32_t kDateTimeAt = 68;
constexpr uint32_t kOffsetAt = 88;
constexpr size_t kTiffSize = 96;

auto isDigit(char c) -> bool { return c >= '0' && c <= '9'; }

auto daysInMonth(int32_t year, uint8_t month) -> uint8_t {
    static constexpr uint8_t kDays[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (month == 2) {
        const bool leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        return leap ? 29 : 28;
    }
    return kDays[month - 1];
}

// http://howardhinnant.github.io/date_algorithms.html — days_from_civil.
auto daysFromCivil(int32_t y, uint32_t m, uint32_t d) -> int32_t {
    y -= (m <= 2) ? 1 : 0;
    const int32_t era = (y >= 0 ? y : y - 399) / 400;
    const auto yoe = static_cast<uint32_t>(y - era * 400);
    const uint32_t doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
    const uint32_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + static_cast<int32_t>(doe) - 719468;
}

void put16(uint8_t* p, uint16_t v) {
    p[0] = static_cast<uint8_t>(v >> 8U);
    p[1] = static_cast<uint8_t>(v & 0xFFU);
}

void put32(uint8_t* p, uint32_t v) {
    p[0] = static_cast<uint8_t>(v >> 24U);
    p[1] = static_cast<uint8_t>((v >> 16U) & 0xFFU);
    p[2] = static_cast<uint8_t>((v >> 8U) & 0xFFU);
    p[3] = static_cast<uint8_t>(v & 0xFFU);
}

void putEntry(uint8_t* p, uint16_t tag, uint16_t type, uint32_t count, uint32_t value) {
    put16(p, tag);
    put16(p + 2, type);
    put32(p + 4, count);
    put32(p + 8, value);
}

auto be16(const uint8_t* p) -> uint16_t {
    return static_cast<uint16_t>((static_cast<uint16_t>(p[0]) << 8U) | p[1]);
}

// A bounds-checked view of one TIFF structure. Every read goes through here,
// and every offset is checked against `n` with no addition that can overflow:
// the data is untrusted (a USB-MSC host can put anything on the card).
struct Tiff {
    const uint8_t* p;
    size_t n;
    bool le;

    auto u16(uint32_t off, uint16_t& out) const -> bool {
        if (off > n || n - off < 2) return false;
        out = le ? static_cast<uint16_t>(p[off] | (p[off + 1] << 8U))
                 : static_cast<uint16_t>((p[off] << 8U) | p[off + 1]);
        return true;
    }

    auto u32(uint32_t off, uint32_t& out) const -> bool {
        if (off > n || n - off < 4) return false;
        const uint32_t b0 = p[off];
        const uint32_t b1 = p[off + 1];
        const uint32_t b2 = p[off + 2];
        const uint32_t b3 = p[off + 3];
        out = le ? (b0 | (b1 << 8U) | (b2 << 16U) | (b3 << 24U))
                 : ((b0 << 24U) | (b1 << 16U) | (b2 << 8U) | b3);
        return true;
    }
};

struct Entry {
    uint16_t type;
    uint32_t count;
    uint32_t at;  // offset of the 4-byte value/offset field
};

auto findEntry(const Tiff& t, uint32_t ifd, uint16_t tag, Entry& out) -> bool {
    uint16_t count = 0;
    if (!t.u16(ifd, count)) return false;
    const uint64_t end = static_cast<uint64_t>(ifd) + 2U + 12ULL * count;
    if (end > t.n) return false;
    for (uint32_t i = 0; i < count; ++i) {
        const uint32_t e = ifd + 2U + 12U * i;
        uint16_t entryTag = 0;
        uint16_t type = 0;
        uint32_t n = 0;
        if (!t.u16(e, entryTag) || !t.u16(e + 2U, type) || !t.u32(e + 4U, n)) return false;
        if (entryTag == tag) {
            out = {type, n, e + 8U};
            return true;
        }
    }
    return false;
}

// The bytes of an ASCII entry of exactly `expect` characters (NUL included).
auto asciiField(const Tiff& t, const Entry& e, uint32_t expect) -> const char* {
    if (e.type != kTypeAscii || e.count != expect) return nullptr;
    uint32_t at = e.at;
    if (expect > 4 && !t.u32(e.at, at)) return nullptr;
    if (at > t.n || t.n - at < expect) return nullptr;
    const char* s = reinterpret_cast<const char*>(t.p + at);
    return s[expect - 1] == '\0' ? s : nullptr;
}

auto twoDigits(const char* s, uint8_t& out) -> bool {
    if (!isDigit(s[0]) || !isDigit(s[1])) return false;
    out = static_cast<uint8_t>((s[0] - '0') * 10 + (s[1] - '0'));
    return true;
}

// "YYYY:MM:DD HH:MM:SS", strictly.
auto parseExifDateTime(const char* s, uint32_t& outLocal) -> bool {
    if (s[4] != ':' || s[7] != ':' || s[10] != ' ' || s[13] != ':' || s[16] != ':') return false;
    uint8_t hi = 0;
    uint8_t lo = 0;
    clockCodec::Civil c{};
    if (!twoDigits(s, hi) || !twoDigits(s + 2, lo)) return false;
    c.year = static_cast<uint16_t>(hi * 100 + lo);
    if (!twoDigits(s + 5, c.month) || !twoDigits(s + 8, c.day) || !twoDigits(s + 11, c.hour) ||
        !twoDigits(s + 14, c.minute) || !twoDigits(s + 17, c.second)) {
        return false;
    }
    outLocal = clockCodec::fromCivil(c);
    return outLocal != 0;
}

// "+HH:MM" / "-HH:MM", strictly.
auto parseExifOffset(const char* s, int16_t& out) -> bool {
    if ((s[0] != '+' && s[0] != '-') || s[3] != ':') return false;
    uint8_t hh = 0;
    uint8_t mm = 0;
    if (!twoDigits(s + 1, hh) || !twoDigits(s + 4, mm) || mm >= 60) return false;
    const int32_t minutes = (s[0] == '-' ? -1 : 1) * (hh * 60 + mm);
    if (!clockCodec::validOffset(minutes)) return false;
    out = static_cast<int16_t>(minutes);
    return true;
}

auto parseTiff(const uint8_t* p, size_t n, uint32_t& outUtc) -> bool {
    if (n < 8) return false;
    Tiff t{p, n, false};
    if (p[0] == 'I' && p[1] == 'I') {
        t.le = true;
    } else if (p[0] != 'M' || p[1] != 'M') {
        return false;
    }
    uint16_t magic = 0;
    uint32_t ifd0 = 0;
    if (!t.u16(2, magic) || magic != 42 || !t.u32(4, ifd0)) return false;

    Entry ptr{};
    if (!findEntry(t, ifd0, kTagExifIfdPointer, ptr)) return false;
    if ((ptr.type != kTypeLong && ptr.type != kTypeIfd) || ptr.count != 1) return false;
    uint32_t exifIfd = 0;
    if (!t.u32(ptr.at, exifIfd)) return false;

    Entry dt{};
    Entry ot{};
    if (!findEntry(t, exifIfd, kTagDateTimeOriginal, dt) ||
        !findEntry(t, exifIfd, kTagOffsetTimeOriginal, ot)) {
        return false;
    }
    const char* dts = asciiField(t, dt, clockCodec::EXIF_DATETIME_LEN);
    const char* ots = asciiField(t, ot, clockCodec::EXIF_OFFSET_LEN);
    uint32_t local = 0;
    int16_t off = 0;
    if (dts == nullptr || ots == nullptr || !parseExifDateTime(dts, local) ||
        !parseExifOffset(ots, off)) {
        return false;
    }
    const int64_t utc = static_cast<int64_t>(local) - static_cast<int64_t>(off) * 60;
    if (utc < 0 || utc > static_cast<int64_t>(UINT32_MAX) ||
        !clockCodec::validUtc(static_cast<uint32_t>(utc))) {
        return false;
    }
    outUtc = static_cast<uint32_t>(utc);
    return true;
}

auto isSof(uint8_t marker) -> bool {
    return marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC;
}

}  // namespace

namespace clockCodec {

auto validUtc(uint32_t utc) -> bool {
    return utc >= cfg::CLOCK_UTC_MIN && utc <= cfg::CLOCK_UTC_MAX;
}

auto validOffset(int32_t off) -> bool {
    return off >= cfg::CLOCK_OFFSET_MIN && off <= cfg::CLOCK_OFFSET_MAX &&
           off % cfg::CLOCK_OFFSET_STEP == 0;
}

auto parseUtc(const char* s, uint32_t& out) -> bool {
    if (s == nullptr) return false;
    uint64_t value = 0;
    size_t digits = 0;
    for (; s[digits] != '\0'; ++digits) {
        if (digits >= 10 || !isDigit(s[digits])) return false;
        value = value * 10U + static_cast<uint64_t>(s[digits] - '0');
    }
    if (digits == 0 || value > UINT32_MAX || !validUtc(static_cast<uint32_t>(value))) return false;
    out = static_cast<uint32_t>(value);
    return true;
}

auto parseOffset(const char* s, int16_t& out) -> bool {
    if (s == nullptr) return false;
    int32_t sign = 1;
    if (*s == '+' || *s == '-') {
        sign = (*s == '-') ? -1 : 1;
        ++s;
    }
    int32_t value = 0;
    size_t digits = 0;
    for (; s[digits] != '\0'; ++digits) {
        if (digits >= 3 || !isDigit(s[digits])) return false;
        value = value * 10 + (s[digits] - '0');
    }
    if (digits == 0 || !validOffset(sign * value)) return false;
    out = static_cast<int16_t>(sign * value);
    return true;
}

auto parseSetClockArgs(const char* remainder, uint32_t& utc, int16_t& off) -> bool {
    if (remainder == nullptr) return false;
    const char* comma = strchr(remainder, ',');
    if (comma == nullptr) return false;
    const size_t utcLen = static_cast<size_t>(comma - remainder);
    // 10 digits is the longest a valid <utc> can be; anything longer is
    // rejected here rather than copied.
    char utcField[11] = {};
    if (utcLen == 0 || utcLen >= sizeof(utcField)) return false;
    memcpy(utcField, remainder, utcLen);
    uint32_t u = 0;
    int16_t o = 0;
    if (!parseUtc(utcField, u) || !parseOffset(comma + 1, o)) return false;
    utc = u;
    off = o;
    return true;
}

auto formatClockCsv(bool known, uint32_t utc, int16_t off, char* buf, size_t n) -> size_t {
    if (buf == nullptr || n == 0) return 0;
    int written = 0;
    if (known && validUtc(utc) && validOffset(off)) {
        written = snprintf(buf, n, "set=1,utc=%lu,utc_offset=%d", static_cast<unsigned long>(utc),
                           static_cast<int>(off));
    } else {
        written = snprintf(buf, n, "set=0");
    }
    if (written <= 0 || static_cast<size_t>(written) >= n) {
        buf[0] = '\0';
        return 0;
    }
    return static_cast<size_t>(written);
}

// http://howardhinnant.github.io/date_algorithms.html — civil_from_days. The
// epoch is unsigned, so z >= 0 and the era arithmetic needs no negative branch.
void toCivil(uint32_t epoch, Civil& out) {
    const auto z = static_cast<int32_t>(epoch / kSecondsPerDay);
    const uint32_t secs = epoch % kSecondsPerDay;
    const int32_t shifted = z + 719468;
    const int32_t era = shifted / 146097;
    const auto doe = static_cast<uint32_t>(shifted - era * 146097);
    const uint32_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const uint32_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const uint32_t mp = (5 * doy + 2) / 153;
    const uint32_t d = doy - (153 * mp + 2) / 5 + 1;
    const uint32_t m = mp < 10 ? mp + 3 : mp - 9;
    const int32_t y = static_cast<int32_t>(yoe) + era * 400 + (m <= 2 ? 1 : 0);
    out.year = static_cast<uint16_t>(y);
    out.month = static_cast<uint8_t>(m);
    out.day = static_cast<uint8_t>(d);
    out.hour = static_cast<uint8_t>(secs / 3600);
    out.minute = static_cast<uint8_t>((secs / 60) % 60);
    out.second = static_cast<uint8_t>(secs % 60);
    out.weekday = static_cast<uint8_t>((z + 4) % 7);  // 1970-01-01 was a Thursday
}

auto fromCivil(const Civil& c) -> uint32_t {
    if (c.year < 1970 || c.year > 2106 || c.month < 1 || c.month > 12 || c.day < 1 ||
        c.day > daysInMonth(c.year, c.month) || c.hour > 23 || c.minute > 59 || c.second > 59) {
        return 0;
    }
    const int64_t days = daysFromCivil(c.year, c.month, c.day);
    const int64_t secs = days * kSecondsPerDay + c.hour * 3600 + c.minute * 60 + c.second;
    if (secs <= 0 || secs > static_cast<int64_t>(UINT32_MAX)) return 0;
    return static_cast<uint32_t>(secs);
}

auto formatExifDateTime(uint32_t local, char* out, size_t n) -> bool {
    if (out == nullptr || n < EXIF_DATETIME_LEN) return false;
    Civil c{};
    toCivil(local, c);
    const int written = snprintf(out, n, "%04u:%02u:%02u %02u:%02u:%02u",
                                 static_cast<unsigned>(c.year), static_cast<unsigned>(c.month),
                                 static_cast<unsigned>(c.day), static_cast<unsigned>(c.hour),
                                 static_cast<unsigned>(c.minute), static_cast<unsigned>(c.second));
    return written == static_cast<int>(EXIF_DATETIME_LEN - 1);
}

auto formatExifOffset(int16_t off, char* out, size_t n) -> bool {
    if (out == nullptr || n < EXIF_OFFSET_LEN || !validOffset(off)) return false;
    const int32_t mag = off < 0 ? -off : off;
    const int written = snprintf(out, n, "%c%02d:%02d", off < 0 ? '-' : '+',
                                 static_cast<int>(mag / 60), static_cast<int>(mag % 60));
    return written == static_cast<int>(EXIF_OFFSET_LEN - 1);
}

auto buildExifApp1(uint32_t utc, int16_t off, uint8_t* out, size_t n) -> size_t {
    if (out == nullptr || n < EXIF_APP1_SIZE || !validUtc(utc) || !validOffset(off)) return 0;
    const uint32_t local = static_cast<uint32_t>(static_cast<int64_t>(utc) + off * 60);
    char dt[EXIF_DATETIME_LEN] = {};
    char ot[EXIF_OFFSET_LEN] = {};
    if (!formatExifDateTime(local, dt, sizeof(dt)) || !formatExifOffset(off, ot, sizeof(ot))) {
        return 0;
    }

    memset(out, 0, EXIF_APP1_SIZE);
    out[0] = 0xFF;
    out[1] = 0xE1;
    put16(out + 2, static_cast<uint16_t>(EXIF_APP1_SIZE - 2));
    memcpy(out + 4, kExifHeader, sizeof(kExifHeader));

    uint8_t* t = out + kTiffStart;
    t[0] = 'M';
    t[1] = 'M';
    put16(t + 2, 42);
    put32(t + 4, kIfd0At);

    // IFD0: one entry, then next-IFD = 0.
    put16(t + kIfd0At, 1);
    putEntry(t + kIfd0At + 2, kTagExifIfdPointer, kTypeLong, 1, kExifIfdAt);
    put32(t + kIfd0At + 14, 0);

    // Exif IFD: three entries in ascending tag order, then next-IFD = 0.
    uint8_t* e = t + kExifIfdAt;
    put16(e, 3);
    put16(e + 2, kTagExifVersion);
    put16(e + 4, kTypeUndefined);
    put32(e + 6, 4);
    memcpy(e + 10, "0231", 4);
    putEntry(e + 14, kTagDateTimeOriginal, kTypeAscii, EXIF_DATETIME_LEN, kDateTimeAt);
    putEntry(e + 26, kTagOffsetTimeOriginal, kTypeAscii, EXIF_OFFSET_LEN, kOffsetAt);
    put32(e + 38, 0);

    memcpy(t + kDateTimeAt, dt, EXIF_DATETIME_LEN);
    memcpy(t + kOffsetAt, ot, EXIF_OFFSET_LEN);
    // t[95] is the pad byte that keeps the segment even; already zeroed.
    static_assert(kTiffStart + kTiffSize == EXIF_APP1_SIZE, "APP1 layout drifted");
    static_assert(kOffsetAt + EXIF_OFFSET_LEN + 1 == kTiffSize, "APP1 data area drifted");
    return EXIF_APP1_SIZE;
}

auto findExifTakenAt(const uint8_t* buf, size_t len, uint32_t& outUtc) -> bool {
    if (buf == nullptr || len < 4 || buf[0] != 0xFF || buf[1] != 0xD8) return false;
    size_t pos = 2;
    while (pos + 2 <= len) {
        if (buf[pos] != 0xFF) return false;
        const uint8_t marker = buf[pos + 1];
        if (marker == 0xFF) {  // fill byte
            ++pos;
            continue;
        }
        if (marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {  // standalone
            pos += 2;
            continue;
        }
        if (marker == 0xDA || marker == 0xD9 || marker == 0xD8 || isSof(marker)) return false;
        if (len - pos < 4) return false;
        const uint16_t segLen = be16(buf + pos + 2);
        if (segLen < 2 || segLen > len - pos - 2) return false;  // truncated
        if (marker == 0xE1 && segLen >= 2 + sizeof(kExifHeader) &&
            memcmp(buf + pos + 4, kExifHeader, sizeof(kExifHeader)) == 0) {
            uint32_t utc = 0;
            if (!parseTiff(buf + pos + kTiffStart, segLen - 2 - sizeof(kExifHeader), utc)) {
                return false;
            }
            outUtc = utc;
            return true;
        }
        pos += 2U + segLen;
    }
    return false;
}

auto exifInsertOffset(const uint8_t* jpeg, size_t len) -> size_t {
    if (jpeg == nullptr || len < 2 || jpeg[0] != 0xFF || jpeg[1] != 0xD8) return 0;
    if (len >= 4 && jpeg[2] == 0xFF && jpeg[3] == 0xE0) {
        if (len < 6) return 0;
        const uint16_t app0 = be16(jpeg + 4);
        if (app0 < 2 || static_cast<size_t>(app0) > len - 4) return 0;
        return 4U + app0;
    }
    return 2;
}

}  // namespace clockCodec
