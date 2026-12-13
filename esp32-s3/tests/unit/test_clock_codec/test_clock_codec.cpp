#include <Arduino.h>
#include <unity.h>

#include <cstring>

#include "ClockCodec.h"
#include "Config.h"

// Every literal below is a contract value: the instant window and offset rules
// of contracts/http/openapi.yaml `ClockState` / `setClock`, the BLE
// `SET_CLOCK:<utc>,<utc_offset>` / `CLOCK:<csv>` grammar of
// contracts/ble/gatt-profile.yaml, and the EXIF tags `PhotoIndexEntry.taken_at`
// names (DateTimeOriginal `YYYY:MM:DD HH:MM:SS`, OffsetTimeOriginal `±HH:MM`).

namespace {

constexpr uint32_t kUtc = 1765625400;  // 2025-12-13T11:30:00Z, the contract example

// A minimal JPEG head: SOI, then APP0/JFIF (16-byte payload) like the Wokwi
// mock, then a DQT stub and SOS.
const uint8_t kJfifHead[] = {0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J',  'F',  'I',  'F',
                             0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
                             0xFF, 0xDB, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xDA, 0x00, 0x02};
// SOI straight into DQT, as a sensor's hardware JPEG often is.
const uint8_t kBareHead[] = {0xFF, 0xD8, 0xFF, 0xDB, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xDA};

// Splice an APP1 into `head` at the codec's own insertion point, exactly as
// the capture path's gather write does.
size_t stamp(const uint8_t* head, size_t headLen, uint32_t utc, int16_t off, uint8_t* out,
             size_t cap) {
    const size_t ins = clockCodec::exifInsertOffset(head, headLen);
    uint8_t app1[cfg::EXIF_APP1_MAX];
    const size_t n = clockCodec::buildExifApp1(utc, off, app1, sizeof(app1));
    if (ins == 0 || n == 0 || headLen + n > cap) return 0;
    memcpy(out, head, ins);
    memcpy(out + ins, app1, n);
    memcpy(out + ins + n, head + ins, headLen - ins);
    return headLen + n;
}

}  // namespace

// --- Range ----------------------------------------------------------------

void testUtcBounds() {
    TEST_ASSERT_FALSE(clockCodec::validUtc(1704067199));
    TEST_ASSERT_TRUE(clockCodec::validUtc(1704067200));
    TEST_ASSERT_TRUE(clockCodec::validUtc(2145916799));
    TEST_ASSERT_FALSE(clockCodec::validUtc(2145916800));
    TEST_ASSERT_FALSE(clockCodec::validUtc(0));
    TEST_ASSERT_FALSE(clockCodec::validUtc(UINT32_MAX));
}

void testOffsetBounds() {
    TEST_ASSERT_FALSE(clockCodec::validOffset(-735));
    TEST_ASSERT_FALSE(clockCodec::validOffset(-721));
    TEST_ASSERT_TRUE(clockCodec::validOffset(-720));
    TEST_ASSERT_TRUE(clockCodec::validOffset(0));
    TEST_ASSERT_TRUE(clockCodec::validOffset(330));  // IST
    TEST_ASSERT_TRUE(clockCodec::validOffset(345));  // Nepal
    TEST_ASSERT_TRUE(clockCodec::validOffset(840));
    TEST_ASSERT_FALSE(clockCodec::validOffset(841));
    TEST_ASSERT_FALSE(clockCodec::validOffset(855));
    TEST_ASSERT_FALSE(clockCodec::validOffset(61));
    TEST_ASSERT_FALSE(clockCodec::validOffset(-1));
}

// --- Strict decimal -------------------------------------------------------

void testParseUtcAcceptsBounds() {
    uint32_t v = 0;
    TEST_ASSERT_TRUE(clockCodec::parseUtc("1704067200", v));
    TEST_ASSERT_EQUAL_UINT32(1704067200, v);
    TEST_ASSERT_TRUE(clockCodec::parseUtc("2145916799", v));
    TEST_ASSERT_EQUAL_UINT32(2145916799, v);
}

void testParseUtcRejectsAndLeavesOutUntouched() {
    const char* bad[] = {"",           "-1",          "+1704067200", " 1704067200", "1704067200 ",
                         "17040672a0", "01704067200", "4294967296",  "1704067199",  "2145916800",
                         "99999999999"};
    for (const char* s : bad) {
        uint32_t v = 42;
        TEST_ASSERT_FALSE_MESSAGE(clockCodec::parseUtc(s, v), s);
        TEST_ASSERT_EQUAL_UINT32_MESSAGE(42, v, s);
    }
    uint32_t v = 42;
    TEST_ASSERT_FALSE(clockCodec::parseUtc(nullptr, v));
}

void testParseOffsetSigns() {
    int16_t o = 0;
    TEST_ASSERT_TRUE(clockCodec::parseOffset("60", o));
    TEST_ASSERT_EQUAL_INT16(60, o);
    TEST_ASSERT_TRUE(clockCodec::parseOffset("+60", o));  // MUST be accepted
    TEST_ASSERT_EQUAL_INT16(60, o);
    TEST_ASSERT_TRUE(clockCodec::parseOffset("-300", o));
    TEST_ASSERT_EQUAL_INT16(-300, o);
    TEST_ASSERT_TRUE(clockCodec::parseOffset("-720", o));
    TEST_ASSERT_EQUAL_INT16(-720, o);
    TEST_ASSERT_TRUE(clockCodec::parseOffset("840", o));
    TEST_ASSERT_EQUAL_INT16(840, o);
    TEST_ASSERT_TRUE(clockCodec::parseOffset("0", o));
    TEST_ASSERT_EQUAL_INT16(0, o);
}

void testParseOffsetRejects() {
    const char* bad[] = {"",     "+",   "-",    "--60", "+-60", "6 0",  " 60", "60 ",
                         "1000", "855", "-735", "61",   "+61",  "0x3C", "60.0"};
    for (const char* s : bad) {
        int16_t o = 7;
        TEST_ASSERT_FALSE_MESSAGE(clockCodec::parseOffset(s, o), s);
        TEST_ASSERT_EQUAL_INT16_MESSAGE(7, o, s);
    }
}

void testParseSetClockArgs() {
    uint32_t u = 0;
    int16_t o = 0;
    TEST_ASSERT_TRUE(clockCodec::parseSetClockArgs("1765625400,60", u, o));
    TEST_ASSERT_EQUAL_UINT32(kUtc, u);
    TEST_ASSERT_EQUAL_INT16(60, o);
    TEST_ASSERT_TRUE(clockCodec::parseSetClockArgs("1765625400,+330", u, o));
    TEST_ASSERT_EQUAL_INT16(330, o);
    TEST_ASSERT_TRUE(clockCodec::parseSetClockArgs("1765625400,-300", u, o));
    TEST_ASSERT_EQUAL_INT16(-300, o);
}

void testParseSetClockArgsRejects() {
    const char* bad[] = {"",
                         ",",
                         "1765625400",
                         "1765625400,",
                         ",60",
                         "1765625400,60,0",
                         "1765625400,,60",
                         "1765625400;60",
                         "1765625400 ,60",
                         "1765625400, 60",
                         "1600000000,60",
                         "1765625400,61",
                         "abc,0",
                         "17656254000,60",
                         "-1765625400,60"};
    for (const char* s : bad) {
        uint32_t u = 9;
        int16_t o = 9;
        TEST_ASSERT_FALSE_MESSAGE(clockCodec::parseSetClockArgs(s, u, o), s);
        TEST_ASSERT_EQUAL_UINT32_MESSAGE(9, u, s);
        TEST_ASSERT_EQUAL_INT16_MESSAGE(9, o, s);
    }
}

// --- CLOCK:<csv> ----------------------------------------------------------

void testFormatClockCsv() {
    char buf[cfg::CLOCK_CSV_BUF_SIZE];
    TEST_ASSERT_GREATER_THAN_UINT32(
        0, static_cast<uint32_t>(clockCodec::formatClockCsv(true, kUtc, 60, buf, sizeof(buf))));
    TEST_ASSERT_EQUAL_STRING("set=1,utc=1765625400,utc_offset=60", buf);
    TEST_ASSERT_EQUAL_UINT32(
        5, static_cast<uint32_t>(clockCodec::formatClockCsv(false, kUtc, 60, buf, sizeof(buf))));
    TEST_ASSERT_EQUAL_STRING("set=0", buf);
    // utc/utc_offset are OMITTED when unknown, never defaulted — and a "known"
    // state carrying an implausible value is reported as unknown.
    (void)clockCodec::formatClockCsv(true, 1600000000, 60, buf, sizeof(buf));
    TEST_ASSERT_EQUAL_STRING("set=0", buf);
    (void)clockCodec::formatClockCsv(true, kUtc, 61, buf, sizeof(buf));
    TEST_ASSERT_EQUAL_STRING("set=0", buf);
}

void testFormatClockCsvWidestFitsAndNeverTruncates() {
    char buf[cfg::CLOCK_CSV_BUF_SIZE];
    const size_t n = clockCodec::formatClockCsv(true, cfg::CLOCK_UTC_MAX, -720, buf, sizeof(buf));
    TEST_ASSERT_EQUAL_UINT32(36, static_cast<uint32_t>(n));
    TEST_ASSERT_EQUAL_STRING("set=1,utc=2145916799,utc_offset=-720", buf);
    char tiny[36];  // one short of the terminator
    TEST_ASSERT_EQUAL_UINT32(0, static_cast<uint32_t>(clockCodec::formatClockCsv(
                                    true, cfg::CLOCK_UTC_MAX, -720, tiny, sizeof(tiny))));
    TEST_ASSERT_EQUAL_STRING("", tiny);
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(clockCodec::formatClockCsv(false, 0, 0, nullptr, 0)));
}

// --- Civil conversion -----------------------------------------------------

void assertCivil(uint32_t epoch, uint16_t y, uint8_t mo, uint8_t d, uint8_t h, uint8_t mi,
                 uint8_t s, uint8_t wd) {
    clockCodec::Civil c{};
    clockCodec::toCivil(epoch, c);
    TEST_ASSERT_EQUAL_UINT16(y, c.year);
    TEST_ASSERT_EQUAL_UINT8(mo, c.month);
    TEST_ASSERT_EQUAL_UINT8(d, c.day);
    TEST_ASSERT_EQUAL_UINT8(h, c.hour);
    TEST_ASSERT_EQUAL_UINT8(mi, c.minute);
    TEST_ASSERT_EQUAL_UINT8(s, c.second);
    TEST_ASSERT_EQUAL_UINT8(wd, c.weekday);
    TEST_ASSERT_EQUAL_UINT32(epoch, clockCodec::fromCivil(c));
}

void testCivilKnownVectors() {
    assertCivil(1704067200, 2024, 1, 1, 0, 0, 0, 1);       // Mon
    assertCivil(1709208000, 2024, 2, 29, 12, 0, 0, 4);     // Thu, leap day
    assertCivil(2145916799, 2037, 12, 31, 23, 59, 59, 4);  // Thu
    assertCivil(kUtc, 2025, 12, 13, 11, 30, 0, 6);         // Sat
    assertCivil(86400, 1970, 1, 2, 0, 0, 0, 5);            // Fri
}

void testFromCivilRejectsImpossibleDates() {
    const clockCodec::Civil bad[] = {
        {2025, 2, 29, 0, 0, 0, 0},     {2100, 2, 29, 0, 0, 0, 0}, {2025, 13, 1, 0, 0, 0, 0},
        {2025, 0, 1, 0, 0, 0, 0},      {2025, 4, 31, 0, 0, 0, 0}, {2025, 1, 0, 0, 0, 0, 0},
        {2025, 1, 1, 24, 0, 0, 0},     {2025, 1, 1, 0, 60, 0, 0}, {2025, 1, 1, 0, 0, 60, 0},
        {1969, 12, 31, 23, 59, 59, 0}, {2107, 1, 1, 0, 0, 0, 0},
    };
    for (const auto& c : bad) {
        TEST_ASSERT_EQUAL_UINT32(0, clockCodec::fromCivil(c));
    }
    const clockCodec::Civil leap2000 = {2000, 2, 29, 0, 0, 0, 0};
    TEST_ASSERT_EQUAL_UINT32(951782400, clockCodec::fromCivil(leap2000));
}

// --- EXIF -----------------------------------------------------------------

void testExifFieldRenderers() {
    char dt[clockCodec::EXIF_DATETIME_LEN];
    char ot[clockCodec::EXIF_OFFSET_LEN];
    TEST_ASSERT_TRUE(clockCodec::formatExifDateTime(kUtc + 3600, dt, sizeof(dt)));
    TEST_ASSERT_EQUAL_STRING("2025:12:13 12:30:00", dt);
    TEST_ASSERT_TRUE(clockCodec::formatExifOffset(60, ot, sizeof(ot)));
    TEST_ASSERT_EQUAL_STRING("+01:00", ot);
    TEST_ASSERT_TRUE(clockCodec::formatExifOffset(0, ot, sizeof(ot)));
    TEST_ASSERT_EQUAL_STRING("+00:00", ot);
    TEST_ASSERT_TRUE(clockCodec::formatExifOffset(-300, ot, sizeof(ot)));
    TEST_ASSERT_EQUAL_STRING("-05:00", ot);
    TEST_ASSERT_TRUE(clockCodec::formatExifOffset(345, ot, sizeof(ot)));
    TEST_ASSERT_EQUAL_STRING("+05:45", ot);
    TEST_ASSERT_TRUE(clockCodec::formatExifOffset(-720, ot, sizeof(ot)));
    TEST_ASSERT_EQUAL_STRING("-12:00", ot);
    TEST_ASSERT_TRUE(clockCodec::formatExifOffset(840, ot, sizeof(ot)));
    TEST_ASSERT_EQUAL_STRING("+14:00", ot);
    TEST_ASSERT_FALSE(clockCodec::formatExifOffset(61, ot, sizeof(ot)));
    TEST_ASSERT_FALSE(clockCodec::formatExifOffset(60, ot, sizeof(ot) - 1));
}

void testExifGoldenBytes() {
    uint8_t app1[cfg::EXIF_APP1_MAX];
    TEST_ASSERT_EQUAL_UINT32(
        106, static_cast<uint32_t>(clockCodec::buildExifApp1(kUtc, 60, app1, sizeof(app1))));
    const uint8_t head[] = {0xFF, 0xE1, 0x00, 0x68, 'E',  'x',  'i',  'f',  0x00,
                            0x00, 'M',  'M',  0x00, 0x2A, 0x00, 0x00, 0x00, 0x08};
    TEST_ASSERT_EQUAL_HEX8_ARRAY(head, app1, sizeof(head));
    // IFD0: one entry, ExifIFDPointer LONG 1 -> 26.
    const uint8_t ifd0[] = {0x00, 0x01, 0x87, 0x69, 0x00, 0x04, 0x00, 0x00, 0x00,
                            0x01, 0x00, 0x00, 0x00, 0x1A, 0x00, 0x00, 0x00, 0x00};
    TEST_ASSERT_EQUAL_HEX8_ARRAY(ifd0, app1 + 18, sizeof(ifd0));
    // Exif IFD: 3 entries; ExifVersion inline "0231".
    const uint8_t exifVersion[] = {0x00, 0x03, 0x90, 0x00, 0x00, 0x07, 0x00,
                                   0x00, 0x00, 0x04, '0',  '2',  '3',  '1'};
    TEST_ASSERT_EQUAL_HEX8_ARRAY(exifVersion, app1 + 36, sizeof(exifVersion));
    TEST_ASSERT_EQUAL_STRING("2025:12:13 12:30:00", reinterpret_cast<const char*>(app1 + 10 + 68));
    TEST_ASSERT_EQUAL_STRING("+01:00", reinterpret_cast<const char*>(app1 + 10 + 88));
    TEST_ASSERT_EQUAL_HEX8(0x00, app1[105]);
}

void testExifBuildRejectsInvalidInputs() {
    uint8_t app1[cfg::EXIF_APP1_MAX];
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(clockCodec::buildExifApp1(1704067199, 0, app1, sizeof(app1))));
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(clockCodec::buildExifApp1(kUtc, 61, app1, sizeof(app1))));
    TEST_ASSERT_EQUAL_UINT32(0,
                             static_cast<uint32_t>(clockCodec::buildExifApp1(kUtc, 0, app1, 105)));
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(clockCodec::buildExifApp1(kUtc, 0, nullptr, 128)));
}

void testExifRoundTripAcrossOffsetsAndYearBoundary() {
    const int16_t offsets[] = {-720, -300, 0, 60, 330, 345, 840};
    // 2024-12-31T23:30:00Z: every non-zero offset moves the LOCAL date across
    // the year boundary one way or the other.
    const uint32_t instants[] = {cfg::CLOCK_UTC_MIN, 1735687800, kUtc, cfg::CLOCK_UTC_MAX};
    for (uint32_t utc : instants) {
        for (int16_t off : offsets) {
            uint8_t jpeg[sizeof(kJfifHead) + cfg::EXIF_APP1_MAX];
            const size_t n = stamp(kJfifHead, sizeof(kJfifHead), utc, off, jpeg, sizeof(jpeg));
            TEST_ASSERT_GREATER_THAN_UINT32(0, static_cast<uint32_t>(n));
            uint32_t back = 0;
            TEST_ASSERT_TRUE(clockCodec::findExifTakenAt(jpeg, n, back));
            TEST_ASSERT_EQUAL_UINT32(utc, back);
        }
    }
}

void testExifRoundTripBareSoi() {
    uint8_t jpeg[sizeof(kBareHead) + cfg::EXIF_APP1_MAX];
    const size_t n = stamp(kBareHead, sizeof(kBareHead), kUtc, -300, jpeg, sizeof(jpeg));
    uint32_t back = 0;
    TEST_ASSERT_TRUE(clockCodec::findExifTakenAt(jpeg, n, back));
    TEST_ASSERT_EQUAL_UINT32(kUtc, back);
}

void testNoApp1IsAbsent() {
    uint32_t back = 77;
    TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(kJfifHead, sizeof(kJfifHead), back));
    TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(kBareHead, sizeof(kBareHead), back));
    TEST_ASSERT_EQUAL_UINT32(77, back);
}

void testInsertOffset() {
    TEST_ASSERT_EQUAL_UINT32(
        20, static_cast<uint32_t>(clockCodec::exifInsertOffset(kJfifHead, sizeof(kJfifHead))));
    TEST_ASSERT_EQUAL_UINT32(
        2, static_cast<uint32_t>(clockCodec::exifInsertOffset(kBareHead, sizeof(kBareHead))));
    const uint8_t soiOnly[] = {0xFF, 0xD8};
    TEST_ASSERT_EQUAL_UINT32(
        2, static_cast<uint32_t>(clockCodec::exifInsertOffset(soiOnly, sizeof(soiOnly))));
    const uint8_t png[] = {0x89, 'P', 'N', 'G'};
    TEST_ASSERT_EQUAL_UINT32(0,
                             static_cast<uint32_t>(clockCodec::exifInsertOffset(png, sizeof(png))));
    TEST_ASSERT_EQUAL_UINT32(0, static_cast<uint32_t>(clockCodec::exifInsertOffset(nullptr, 10)));
    TEST_ASSERT_EQUAL_UINT32(0, static_cast<uint32_t>(clockCodec::exifInsertOffset(kJfifHead, 1)));
}

// --- Hostile input --------------------------------------------------------
//
// Everything findExifTakenAt() reads comes off the SD card, which a USB-MSC
// host can write anything to, and everything parseSetClockArgs() reads comes
// off the air. Each test below must either reject or return a plausible value
// — never read out of bounds (the host harness runs these under ASan).

namespace {

// Byte offsets inside the 106-byte APP1, marker included (TIFF header at 10).
constexpr size_t kAtMagic = 12;
constexpr size_t kAtIfd0 = 14;
constexpr size_t kAtIfd0Count = 18;
constexpr size_t kAtPtrEntry = 20;
constexpr size_t kAtExifCount = 36;
constexpr size_t kAtVersionEntry = 38;
constexpr size_t kAtDateEntry = 50;
constexpr size_t kAtOffsetEntry = 62;
constexpr size_t kAtExifNext = 74;
constexpr size_t kAtDateText = 78;
constexpr size_t kAtOffsetText = 98;

void put16be(uint8_t* p, uint16_t v) {
    p[0] = static_cast<uint8_t>(v >> 8U);
    p[1] = static_cast<uint8_t>(v);
}

void put32be(uint8_t* p, uint32_t v) {
    put16be(p, static_cast<uint16_t>(v >> 16U));
    put16be(p + 2, static_cast<uint16_t>(v));
}

void swap16(uint8_t* p) {
    const uint8_t t = p[0];
    p[0] = p[1];
    p[1] = t;
}

void swap32(uint8_t* p) {
    uint8_t t = p[0];
    p[0] = p[3];
    p[3] = t;
    t = p[1];
    p[1] = p[2];
    p[2] = t;
}

void swapEntry(uint8_t* e, bool inlineBytes) {
    swap16(e);
    swap16(e + 2);
    swap32(e + 4);
    if (!inlineBytes) swap32(e + 8);
}

// A freshly built APP1 for (kUtc, +60) — local 2025:12:13 12:30:00.
struct App1 {
    uint8_t b[clockCodec::EXIF_APP1_SIZE];
    App1() { (void)clockCodec::buildExifApp1(kUtc, 60, b, sizeof(b)); }
    // SOI + this segment + SOS, the smallest buffer the walker accepts.
    size_t asJpeg(uint8_t* out) const {
        out[0] = 0xFF;
        out[1] = 0xD8;
        memcpy(out + 2, b, sizeof(b));
        out[2 + sizeof(b)] = 0xFF;
        out[3 + sizeof(b)] = 0xDA;
        return sizeof(b) + 4;
    }
    bool find(uint32_t& out) const {
        uint8_t jpeg[clockCodec::EXIF_APP1_SIZE + 4];
        const size_t n = asJpeg(jpeg);
        return clockCodec::findExifTakenAt(jpeg, n, out);
    }
    void setDate(const char* s) { memcpy(b + kAtDateText, s, 19); }
    void setOffset(const char* s) { memcpy(b + kAtOffsetText, s, 6); }
};

void assertAbsent(const App1& a, const char* why) {
    uint32_t back = 1234;
    TEST_ASSERT_FALSE_MESSAGE(a.find(back), why);
    TEST_ASSERT_EQUAL_UINT32_MESSAGE(1234, back, why);
}

}  // namespace

void testSetClockBoundsAndSigns() {
    struct Case {
        const char* in;
        bool ok;
    };
    const Case cases[] = {
        {"1704067199,0", false},    {"1704067200,0", true},     {"2145916799,0", true},
        {"2145916800,0", false},    {"1765625400,-735", false}, {"1765625400,-721", false},
        {"1765625400,-720", true},  {"1765625400,-705", true},  {"1765625400,840", true},
        {"1765625400,+840", true},  {"1765625400,841", false},  {"1765625400,855", false},
        {"1765625400,-0", true},    {"1765625400,+0", true},    {"1765625400,015", true},
        {"1765625400,007", false},  {"1765625400,0060", false}, {"1765625400,+", false},
        {"1765625400,-", false},    {"1765625400,+-60", false}, {"1765625400,-+60", false},
        {"1765625400,++60", false}, {"+1765625400,60", false},  {"-1765625400,60", false},
    };
    for (const auto& c : cases) {
        uint32_t u = 0;
        int16_t o = 0;
        TEST_ASSERT_EQUAL_MESSAGE(c.ok, clockCodec::parseSetClockArgs(c.in, u, o), c.in);
    }
}

void testSetClockMalformedNeverTouchesOutputs() {
    char longGarbage[300];
    memset(longGarbage, 'A', sizeof(longGarbage) - 1);
    longGarbage[sizeof(longGarbage) - 1] = '\0';
    char longDigits[300];
    memset(longDigits, '1', sizeof(longDigits) - 1);
    longDigits[sizeof(longDigits) - 1] = '\0';
    longDigits[100] = ',';
    const char* bad[] = {"4294967296,0",
                         "18446744073709551616,0",
                         "99999999999999999999999,0",
                         "1765625400,99999999999",
                         "1765625400,60\n",
                         "1765625400,60\r\n",
                         "1765625400,60 ",
                         "1765625400\t,60",
                         "SET_CLOCK:1765625400,60",
                         "1765625400,60,",
                         "1765625400,60,60",
                         ",,",
                         longGarbage,
                         longDigits};
    for (const char* s : bad) {
        uint32_t u = 5;
        int16_t o = 5;
        TEST_ASSERT_FALSE_MESSAGE(clockCodec::parseSetClockArgs(s, u, o), s);
        TEST_ASSERT_EQUAL_UINT32(5, u);
        TEST_ASSERT_EQUAL_INT16(5, o);
    }
    uint32_t u = 5;
    int16_t o = 5;
    TEST_ASSERT_FALSE(clockCodec::parseSetClockArgs(nullptr, u, o));
}

void testParseUtcOverflowDigits() {
    const char* bad[] = {"4294967295",     "4294967296", "9999999999",    "0000000000",
                         "00001704067200", "\xff",       "1704067200\xff"};
    for (const char* s : bad) {
        uint32_t v = 3;
        TEST_ASSERT_FALSE_MESSAGE(clockCodec::parseUtc(s, v), s);
        TEST_ASSERT_EQUAL_UINT32(3, v);
    }
}

void testTruncationAtEveryLength() {
    uint8_t jpeg[sizeof(kJfifHead) + cfg::EXIF_APP1_MAX];
    const size_t n = stamp(kJfifHead, sizeof(kJfifHead), kUtc, 60, jpeg, sizeof(jpeg));
    const size_t app1End = 20 + clockCodec::EXIF_APP1_SIZE;
    for (size_t len = 0; len <= n; ++len) {
        uint32_t back = 0;
        const bool ok = clockCodec::findExifTakenAt(jpeg, len, back);
        TEST_ASSERT_EQUAL_MESSAGE(len >= app1End, ok, "truncation boundary");
        if (ok) TEST_ASSERT_EQUAL_UINT32(kUtc, back);
    }
}

void testEveryByteCorruptionIsSafe() {
    const uint8_t masks[] = {0xFF, 0x01, 0x80, 0x10};
    for (size_t i = 0; i < clockCodec::EXIF_APP1_SIZE; ++i) {
        for (uint8_t mask : masks) {
            App1 a;
            a.b[i] ^= mask;
            uint32_t back = 0;
            if (a.find(back)) {
                TEST_ASSERT_TRUE_MESSAGE(clockCodec::validUtc(back), "corrupt byte gave a bad utc");
            }
        }
    }
}

void testLittleEndianTiffIsHonoured() {
    App1 a;
    a.b[10] = 'I';
    a.b[11] = 'I';
    swap16(a.b + kAtMagic);
    swap32(a.b + kAtIfd0);
    swap16(a.b + kAtIfd0Count);
    swapEntry(a.b + kAtPtrEntry, false);
    swap32(a.b + kAtPtrEntry + 12);
    swap16(a.b + kAtExifCount);
    swapEntry(a.b + kAtVersionEntry, true);
    swapEntry(a.b + kAtDateEntry, false);
    swapEntry(a.b + kAtOffsetEntry, false);
    swap32(a.b + kAtExifNext);
    uint32_t back = 0;
    TEST_ASSERT_TRUE(a.find(back));
    TEST_ASSERT_EQUAL_UINT32(kUtc, back);
}

void testBadTiffHeaderIsAbsent() {
    {
        App1 a;
        a.b[10] = 'M';
        a.b[11] = 'I';
        assertAbsent(a, "mixed byte order");
    }
    {
        App1 a;
        put16be(a.b + kAtMagic, 43);
        assertAbsent(a, "magic 43");
    }
    {
        App1 a;
        put32be(a.b + kAtIfd0, 0xFFFFFFFF);
        assertAbsent(a, "IFD0 offset past end");
    }
    {
        App1 a;
        put32be(a.b + kAtIfd0, 95);
        assertAbsent(a, "IFD0 straddles the end");
    }
}

void testWrongExifPointerIsAbsent() {
    const uint32_t targets[] = {0xFFFFFFFF, 96, 95, 94, 0, 8};
    for (uint32_t t : targets) {
        App1 a;
        put32be(a.b + kAtPtrEntry + 8, t);
        assertAbsent(a, "bad 8769 target");
    }
    App1 a;
    put16be(a.b + kAtPtrEntry + 2, 3);  // SHORT, not LONG
    assertAbsent(a, "8769 wrong type");
    App1 c;
    put32be(c.b + kAtPtrEntry + 4, 2);
    assertAbsent(c, "8769 count 2");
}

void testHugeIfdCountsAreAbsent() {
    App1 a;
    put16be(a.b + kAtIfd0Count, 0xFFFF);
    assertAbsent(a, "IFD0 count 0xFFFF");
    App1 b;
    put16be(b.b + kAtExifCount, 0xFFFF);
    assertAbsent(b, "Exif IFD count 0xFFFF");
    App1 c;
    put16be(c.b + kAtIfd0Count, 0);
    assertAbsent(c, "IFD0 empty");
    App1 d;
    put16be(d.b + kAtExifCount, 2);  // drops 9011
    assertAbsent(d, "Exif IFD truncated to 2 entries");
}

void testAsciiFieldsOutOfBoundsAreAbsent() {
    const uint32_t targets[] = {0xFFFFFFF0, 0x7FFFFFFF, 77, 90, 96};
    for (uint32_t t : targets) {
        App1 a;
        put32be(a.b + kAtDateEntry + 8, t);
        assertAbsent(a, "9003 offset out of bounds");
        App1 b;
        put32be(b.b + kAtOffsetEntry + 8, t);
        assertAbsent(b, "9011 offset out of bounds");
    }
    App1 c;
    put32be(c.b + kAtDateEntry + 4, 19);
    assertAbsent(c, "9003 count 19");
    App1 d;
    put32be(d.b + kAtDateEntry + 4, 0xFFFFFFFF);
    assertAbsent(d, "9003 count huge");
    App1 e;
    put32be(e.b + kAtOffsetEntry + 4, 6);
    assertAbsent(e, "9011 count 6");
    App1 f;
    f.b[kAtDateText + 19] = 'X';
    assertAbsent(f, "9003 not NUL-terminated");
    App1 g;
    put16be(g.b + kAtDateEntry + 2, 7);
    assertAbsent(g, "9003 UNDEFINED, not ASCII");
}

void testMissingTagsAreAbsent() {
    App1 a;
    put16be(a.b + kAtOffsetEntry, 0x9012);
    assertAbsent(a, "no 9011");
    App1 b;
    put16be(b.b + kAtDateEntry, 0x9004);
    assertAbsent(b, "no 9003");
    App1 c;
    put16be(c.b + kAtPtrEntry, 0x8825);  // GPS pointer, not Exif
    assertAbsent(c, "no 8769");
}

void testImplausibleOrMalformedFieldsAreAbsent() {
    const char* dates[] = {
        "2025:02:30 12:00:00", "2025:13:01 12:00:00", "2025:12:13 24:00:00", "2025:12:13 12:60:00",
        "2025:12:13 12:30:60", "2025-12-13 12:30:00", "2025:12:13T12:30:00", "2025:12:1a 12:30:00",
        "    :  :     :  :  ", "2023:12:31 23:59:59", "2038:01:01 01:00:01"};
    for (const char* d : dates) {
        App1 a;
        a.setDate(d);
        assertAbsent(a, d);
    }
    const char* offsets[] = {"+14:15", "-12:15", "+01:07", "+01:60",
                             "x01:00", "+01-00", "+1:000", "      "};
    for (const char* o : offsets) {
        App1 a;
        a.setOffset(o);
        assertAbsent(a, o);
    }
}

void testRangeEdgesThroughTheOffset() {
    // 2038-01-01 00:30 local at +01:00 is 2037-12-31T23:30Z: inside the window
    // even though the LOCAL year is 2038.
    App1 a;
    a.setDate("2038:01:01 00:30:00");
    uint32_t back = 0;
    TEST_ASSERT_TRUE(a.find(back));
    TEST_ASSERT_EQUAL_UINT32(2145915000, back);
    // The same local time at +00:00 is past the window.
    a.setOffset("+00:00");
    assertAbsent(a, "2038-01-01T00:30Z");
    // -00:00 is a valid spelling of zero.
    App1 b;
    b.setOffset("-00:00");
    TEST_ASSERT_TRUE(b.find(back));
    TEST_ASSERT_EQUAL_UINT32(kUtc + 3600, back);
}

void testSegmentWalk() {
    App1 a;
    uint8_t buf[256];
    uint32_t back = 0;

    // An XMP APP1 and an APP2 ahead of the Exif APP1 are skipped by length.
    size_t n = 0;
    const uint8_t prefix[] = {0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x08, 'h',  't',  't',  'p',
                              ':',  '/',  0xFF, 0xE2, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xFF};
    memcpy(buf, prefix, sizeof(prefix));  // the trailing FF is a fill byte
    n = sizeof(prefix);
    memcpy(buf + n, a.b, sizeof(a.b));
    n += sizeof(a.b);
    TEST_ASSERT_TRUE(clockCodec::findExifTakenAt(buf, n, back));
    TEST_ASSERT_EQUAL_UINT32(kUtc, back);

    // Behind SOS, behind SOF0, behind EOI: not a header any more.
    const uint8_t stops[] = {0xDA, 0xC0, 0xC2, 0xD9};
    for (uint8_t m : stops) {
        const uint8_t head[] = {0xFF, 0xD8, 0xFF, m, 0x00, 0x02};
        memcpy(buf, head, sizeof(head));
        memcpy(buf + sizeof(head), a.b, sizeof(a.b));
        TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(buf, sizeof(head) + sizeof(a.b), back));
    }

    // Segment lengths below 2, and a non-marker byte where a marker belongs.
    const uint16_t lens[] = {0, 1};
    for (uint16_t l : lens) {
        const uint8_t head[] = {0xFF, 0xD8, 0xFF, 0xE0, 0x00, static_cast<uint8_t>(l)};
        memcpy(buf, head, sizeof(head));
        memcpy(buf + sizeof(head), a.b, sizeof(a.b));
        TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(buf, sizeof(head) + sizeof(a.b), back));
    }
    const uint8_t garbage[] = {0xFF, 0xD8, 0x00, 0xE1};
    memcpy(buf, garbage, sizeof(garbage));
    memcpy(buf + sizeof(garbage), a.b, sizeof(a.b));
    TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(buf, sizeof(garbage) + sizeof(a.b), back));

    // An APP1 whose declared length runs past the buffer.
    App1 big;
    put16be(big.b + 2, 0xFFFF);
    assertAbsent(big, "APP1 length past the buffer");

    // Not a JPEG at all.
    const uint8_t png[] = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
    TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(png, sizeof(png), back));
    TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(nullptr, 100, back));
}

void testInsertOffsetHostileApp0() {
    const uint8_t hugeApp0[] = {0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xFF, 'J', 'F', 'I', 'F'};
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(clockCodec::exifInsertOffset(hugeApp0, sizeof(hugeApp0))));
    const uint8_t zeroApp0[] = {0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x00};
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(clockCodec::exifInsertOffset(zeroApp0, sizeof(zeroApp0))));
    const uint8_t cutApp0[] = {0xFF, 0xD8, 0xFF, 0xE0, 0x00};
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(clockCodec::exifInsertOffset(cutApp0, sizeof(cutApp0))));
    // An APP0 that exactly fills the buffer is still a valid insertion point.
    const uint8_t exactApp0[] = {0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x02};
    TEST_ASSERT_EQUAL_UINT32(
        6, static_cast<uint32_t>(clockCodec::exifInsertOffset(exactApp0, sizeof(exactApp0))));
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testUtcBounds);
    RUN_TEST(testOffsetBounds);
    RUN_TEST(testParseUtcAcceptsBounds);
    RUN_TEST(testParseUtcRejectsAndLeavesOutUntouched);
    RUN_TEST(testParseOffsetSigns);
    RUN_TEST(testParseOffsetRejects);
    RUN_TEST(testParseSetClockArgs);
    RUN_TEST(testParseSetClockArgsRejects);
    RUN_TEST(testFormatClockCsv);
    RUN_TEST(testFormatClockCsvWidestFitsAndNeverTruncates);
    RUN_TEST(testCivilKnownVectors);
    RUN_TEST(testFromCivilRejectsImpossibleDates);
    RUN_TEST(testExifFieldRenderers);
    RUN_TEST(testExifGoldenBytes);
    RUN_TEST(testExifBuildRejectsInvalidInputs);
    RUN_TEST(testExifRoundTripAcrossOffsetsAndYearBoundary);
    RUN_TEST(testExifRoundTripBareSoi);
    RUN_TEST(testNoApp1IsAbsent);
    RUN_TEST(testInsertOffset);
    RUN_TEST(testSetClockBoundsAndSigns);
    RUN_TEST(testSetClockMalformedNeverTouchesOutputs);
    RUN_TEST(testParseUtcOverflowDigits);
    RUN_TEST(testTruncationAtEveryLength);
    RUN_TEST(testEveryByteCorruptionIsSafe);
    RUN_TEST(testLittleEndianTiffIsHonoured);
    RUN_TEST(testBadTiffHeaderIsAbsent);
    RUN_TEST(testWrongExifPointerIsAbsent);
    RUN_TEST(testHugeIfdCountsAreAbsent);
    RUN_TEST(testAsciiFieldsOutOfBoundsAreAbsent);
    RUN_TEST(testMissingTagsAreAbsent);
    RUN_TEST(testImplausibleOrMalformedFieldsAreAbsent);
    RUN_TEST(testRangeEdgesThroughTheOffset);
    RUN_TEST(testSegmentWalk);
    RUN_TEST(testInsertOffsetHostileApp0);
    UNITY_END();
}

void loop() { delay(1000); }
