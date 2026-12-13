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
    UNITY_END();
}

void loop() { delay(1000); }
