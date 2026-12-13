#include <Arduino.h>
#include <unity.h>

#include <cstring>

#include "ClockCodec.h"
#include "Config.h"
#include "PocHardware.h"

// PCF85063A calendar registers 0x04..0x0A (datasheet §8.4): Seconds (bit 7 =
// OS, oscillator stopped), Minutes, Hours (24 h), Days, Weekdays, Months,
// Years — all BCD. The codec is pure, so it is exercised on every board even
// though only the Waveshare POC carries the chip.

namespace {

using pocHardware::DateTime;
using pocHardware::RtcRead;

// 2025-12-13 11:30:00, a Saturday (weekday 6).
const uint8_t kSample[pocHardware::RTC_REGISTER_COUNT] = {0x00, 0x30, 0x11, 0x13, 0x06, 0x12, 0x25};

bool sameDate(const DateTime& a, const DateTime& b) {
    return a.year == b.year && a.month == b.month && a.day == b.day && a.hour == b.hour &&
           a.minute == b.minute && a.second == b.second;
}

}  // namespace

void testDecodeSample() {
    DateTime out{};
    TEST_ASSERT_EQUAL(static_cast<int>(RtcRead::Ok),
                      static_cast<int>(pocHardware::decodeRtc(kSample, out)));
    TEST_ASSERT_EQUAL_UINT16(2025, out.year);
    TEST_ASSERT_EQUAL_UINT8(12, out.month);
    TEST_ASSERT_EQUAL_UINT8(13, out.day);
    TEST_ASSERT_EQUAL_UINT8(11, out.hour);
    TEST_ASSERT_EQUAL_UINT8(30, out.minute);
    TEST_ASSERT_EQUAL_UINT8(0, out.second);
}

// OS set means the oscillator stopped at some point since the last write: the
// contract's "oscillator stopped ⇒ time unknown". The time is not even decoded.
void testOscillatorStoppedFlag() {
    uint8_t raw[pocHardware::RTC_REGISTER_COUNT];
    memcpy(raw, kSample, sizeof(raw));
    raw[0] |= 0x80U;
    DateTime out = {1999, 1, 1, 1, 1, 1};
    TEST_ASSERT_EQUAL(static_cast<int>(RtcRead::Stopped),
                      static_cast<int>(pocHardware::decodeRtc(raw, out)));
    TEST_ASSERT_EQUAL_UINT16(1999, out.year);  // untouched
    // OS wins over every other defect.
    raw[5] = 0xFF;
    TEST_ASSERT_EQUAL(static_cast<int>(RtcRead::Stopped),
                      static_cast<int>(pocHardware::decodeRtc(raw, out)));
}

void testUnusedBitsAreMasked() {
    uint8_t raw[pocHardware::RTC_REGISTER_COUNT];
    memcpy(raw, kSample, sizeof(raw));
    raw[1] |= 0x80U;  // Minutes bit 7 unused
    raw[2] |= 0xC0U;  // Hours bits 7..6 unused in 24 h mode
    raw[3] |= 0xC0U;  // Days bits 7..6 unused
    raw[4] = 0xFF;    // Weekday ignored entirely
    raw[5] |= 0xE0U;  // Months bits 7..5 unused
    DateTime out{};
    TEST_ASSERT_EQUAL(static_cast<int>(RtcRead::Ok),
                      static_cast<int>(pocHardware::decodeRtc(raw, out)));
    TEST_ASSERT_EQUAL_UINT8(30, out.minute);
    TEST_ASSERT_EQUAL_UINT8(11, out.hour);
    TEST_ASSERT_EQUAL_UINT8(13, out.day);
    TEST_ASSERT_EQUAL_UINT8(12, out.month);
}

void testInvalidRegistersRejected() {
    struct Case {
        size_t reg;
        uint8_t value;
    };
    const Case cases[] = {
        {0, 0x1A}, {0, 0x60}, {1, 0x5A}, {1, 0x60}, {2, 0x24}, {2, 0x3F}, {3, 0x00},
        {3, 0x32}, {3, 0x0A}, {5, 0x00}, {5, 0x13}, {5, 0x1F}, {6, 0xA0}, {6, 0x9A},
    };
    for (const auto& c : cases) {
        uint8_t raw[pocHardware::RTC_REGISTER_COUNT];
        memcpy(raw, kSample, sizeof(raw));
        raw[c.reg] = c.value;
        DateTime out = {1999, 1, 1, 1, 1, 1};
        TEST_ASSERT_EQUAL(static_cast<int>(RtcRead::Invalid),
                          static_cast<int>(pocHardware::decodeRtc(raw, out)));
        TEST_ASSERT_EQUAL_UINT16(1999, out.year);
    }
}

void testEncodeClearsOsAndIs24Hour() {
    const DateTime v = {2037, 12, 31, 23, 59, 59};
    uint8_t raw[pocHardware::RTC_REGISTER_COUNT] = {};
    TEST_ASSERT_TRUE(pocHardware::encodeRtc(v, 4, raw));
    const uint8_t expect[pocHardware::RTC_REGISTER_COUNT] = {0x59, 0x59, 0x23, 0x31,
                                                             0x04, 0x12, 0x37};
    TEST_ASSERT_EQUAL_HEX8_ARRAY(expect, raw, sizeof(raw));
    TEST_ASSERT_EQUAL_HEX8(0, raw[0] & 0x80U);
}

void testEncodeRejectsOutOfRange() {
    const DateTime bad[] = {
        {1999, 1, 1, 0, 0, 0},  {2100, 1, 1, 0, 0, 0},  {2025, 0, 1, 0, 0, 0},
        {2025, 13, 1, 0, 0, 0}, {2025, 1, 0, 0, 0, 0},  {2025, 1, 32, 0, 0, 0},
        {2025, 1, 1, 24, 0, 0}, {2025, 1, 1, 0, 60, 0}, {2025, 1, 1, 0, 0, 60},
    };
    for (const auto& v : bad) {
        uint8_t raw[pocHardware::RTC_REGISTER_COUNT] = {0xAA, 0xAA, 0xAA, 0xAA, 0xAA, 0xAA, 0xAA};
        TEST_ASSERT_FALSE(pocHardware::encodeRtc(v, 0, raw));
    }
    uint8_t raw[pocHardware::RTC_REGISTER_COUNT] = {};
    const DateTime ok = {2025, 1, 1, 0, 0, 0};
    TEST_ASSERT_FALSE(pocHardware::encodeRtc(ok, 7, raw));
}

// Every instant the contract allows survives epoch -> civil -> registers ->
// civil -> epoch, which is exactly the set -> power off -> boot seeding path.
void testContractRangeRoundTripsThroughTheRegisters() {
    const uint32_t instants[] = {cfg::CLOCK_UTC_MIN, 1709208000, 1765625400, 1735689599,
                                 cfg::CLOCK_UTC_MAX};
    for (uint32_t utc : instants) {
        clockCodec::Civil c{};
        clockCodec::toCivil(utc, c);
        const DateTime v = {c.year, c.month, c.day, c.hour, c.minute, c.second};
        uint8_t raw[pocHardware::RTC_REGISTER_COUNT] = {};
        TEST_ASSERT_TRUE(pocHardware::encodeRtc(v, c.weekday, raw));
        TEST_ASSERT_EQUAL_UINT8(c.weekday, raw[4]);
        DateTime back{};
        TEST_ASSERT_EQUAL(static_cast<int>(RtcRead::Ok),
                          static_cast<int>(pocHardware::decodeRtc(raw, back)));
        TEST_ASSERT_TRUE(sameDate(v, back));
        const clockCodec::Civil bc = {back.year,   back.month,  back.day, back.hour,
                                      back.minute, back.second, 0};
        TEST_ASSERT_EQUAL_UINT32(utc, clockCodec::fromCivil(bc));
    }
}

// A board without the chip behaves exactly like an I2C bus that never answers:
// the boot seeding treats both as "no information", not as "time unknown".
void testNoRtcBehavesLikeABusError() {
#if !defined(BOARD_WAVESHARE_POC)
    DateTime out = {1999, 1, 1, 1, 1, 1};
    TEST_ASSERT_EQUAL(static_cast<int>(RtcRead::BusError),
                      static_cast<int>(pocHardware::readRtcStatus(out)));
    TEST_ASSERT_FALSE(pocHardware::readRtc(out));
    TEST_ASSERT_EQUAL_UINT16(1999, out.year);
    const DateTime v = {2025, 12, 13, 11, 30, 0};
    TEST_ASSERT_FALSE(pocHardware::writeRtc(v, 6));
#else
    TEST_MESSAGE("POC build: the chip is real; covered by the bleak RTC witness");
#endif
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testDecodeSample);
    RUN_TEST(testOscillatorStoppedFlag);
    RUN_TEST(testUnusedBitsAreMasked);
    RUN_TEST(testInvalidRegistersRejected);
    RUN_TEST(testEncodeClearsOsAndIs24Hour);
    RUN_TEST(testEncodeRejectsOutOfRange);
    RUN_TEST(testContractRangeRoundTripsThroughTheRegisters);
    RUN_TEST(testNoRtcBehavesLikeABusError);
    UNITY_END();
}

void loop() { delay(1000); }
