#include <Arduino.h>
#include <unity.h>

#include <cstring>

#include "CameraHandler.h"
#include "CameraSettingsCodec.h"
#include "Config.h"

namespace {

camera::Settings defaults() {
    return {camera::LightFrequency::Hz50, 0, camera::LowLight::Auto, camera::Orientation::Normal};
}

}  // namespace

// --- Token spelling -------------------------------------------------------
//
// These strings ARE the contract (contracts/ble/gatt-profile.yaml and the
// CameraSettings schema in openapi.yaml). Pinning them here means a rename
// fails the build rather than silently breaking every app that speaks it.

void testLightFrequencyTokens() {
    TEST_ASSERT_EQUAL_STRING("hz50", cameraCodec::lightFrequency(camera::LightFrequency::Hz50));
    TEST_ASSERT_EQUAL_STRING("hz60", cameraCodec::lightFrequency(camera::LightFrequency::Hz60));
    TEST_ASSERT_EQUAL_STRING("auto", cameraCodec::lightFrequency(camera::LightFrequency::Auto));
}

void testLowLightTokens() {
    TEST_ASSERT_EQUAL_STRING("off", cameraCodec::lowLight(camera::LowLight::Off));
    TEST_ASSERT_EQUAL_STRING("on", cameraCodec::lowLight(camera::LowLight::On));
    TEST_ASSERT_EQUAL_STRING("auto", cameraCodec::lowLight(camera::LowLight::Auto));
}

void testOrientationTokens() {
    TEST_ASSERT_EQUAL_STRING("normal", cameraCodec::orientation(camera::Orientation::Normal));
    TEST_ASSERT_EQUAL_STRING("flip", cameraCodec::orientation(camera::Orientation::Flip));
    TEST_ASSERT_EQUAL_STRING("mirror", cameraCodec::orientation(camera::Orientation::Mirror));
    TEST_ASSERT_EQUAL_STRING("rotate180", cameraCodec::orientation(camera::Orientation::Rotate180));
}

// --- Round trip -----------------------------------------------------------

void testEveryValueRoundTrips() {
    const camera::LightFrequency freqs[] = {
        camera::LightFrequency::Hz50, camera::LightFrequency::Hz60, camera::LightFrequency::Auto};
    for (auto f : freqs) {
        camera::LightFrequency back{};
        TEST_ASSERT_TRUE(cameraCodec::parseLightFrequency(cameraCodec::lightFrequency(f), back));
        TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(f), static_cast<uint8_t>(back));
    }

    const camera::Orientation orients[] = {camera::Orientation::Normal, camera::Orientation::Flip,
                                           camera::Orientation::Mirror,
                                           camera::Orientation::Rotate180};
    for (auto o : orients) {
        camera::Orientation back{};
        TEST_ASSERT_TRUE(cameraCodec::parseOrientation(cameraCodec::orientation(o), back));
        TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(o), static_cast<uint8_t>(back));
    }
}

// --- Strict rejection -----------------------------------------------------
//
// The contract says an out-of-range value changes NOTHING. Coercing an unknown
// token to a default would break that in the least visible way possible, so
// every parser must reject rather than substitute.

void testUnknownTokensRejected() {
    camera::LightFrequency f = camera::LightFrequency::Hz50;
    TEST_ASSERT_FALSE(cameraCodec::parseLightFrequency("hz99", f));
    TEST_ASSERT_FALSE(cameraCodec::parseLightFrequency("", f));
    TEST_ASSERT_FALSE(cameraCodec::parseLightFrequency(nullptr, f));
    TEST_ASSERT_FALSE(cameraCodec::parseLightFrequency("HZ50", f));  // case-sensitive
    // Untouched by every failed parse.
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(camera::LightFrequency::Hz50),
                            static_cast<uint8_t>(f));

    camera::Orientation o = camera::Orientation::Normal;
    TEST_ASSERT_FALSE(cameraCodec::parseOrientation("upside_down", o));
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(camera::Orientation::Normal),
                            static_cast<uint8_t>(o));
}

void testExposureBiasBounds() {
    int8_t v = 0;
    TEST_ASSERT_TRUE(cameraCodec::parseExposureBias("-2", v));
    TEST_ASSERT_EQUAL_INT8(-2, v);
    TEST_ASSERT_TRUE(cameraCodec::parseExposureBias("2", v));
    TEST_ASSERT_EQUAL_INT8(2, v);
    TEST_ASSERT_TRUE(cameraCodec::parseExposureBias("0", v));
    TEST_ASSERT_EQUAL_INT8(0, v);

    v = 1;
    TEST_ASSERT_FALSE(cameraCodec::parseExposureBias("3", v));
    TEST_ASSERT_FALSE(cameraCodec::parseExposureBias("-3", v));
    TEST_ASSERT_FALSE(cameraCodec::parseExposureBias("", v));
    // Trailing junk must not be silently truncated to a valid number — this is
    // why the parser uses strtol and checks the end pointer rather than atoi.
    TEST_ASSERT_FALSE(cameraCodec::parseExposureBias("1x", v));
    TEST_ASSERT_FALSE(cameraCodec::parseExposureBias("--1", v));
    TEST_ASSERT_EQUAL_INT8(1, v);  // untouched throughout
}

// --- applyKeyValue --------------------------------------------------------

void testApplyKeyValue() {
    camera::Settings s = defaults();

    TEST_ASSERT_TRUE(cameraCodec::applyKeyValue(s, "light_frequency", "hz60"));
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(camera::LightFrequency::Hz60),
                            static_cast<uint8_t>(s.lightFrequency));

    TEST_ASSERT_TRUE(cameraCodec::applyKeyValue(s, "exposure_bias", "-1"));
    TEST_ASSERT_EQUAL_INT8(-1, s.exposureBias);

    TEST_ASSERT_TRUE(cameraCodec::applyKeyValue(s, "low_light", "on"));
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(camera::LowLight::On),
                            static_cast<uint8_t>(s.lowLight));

    TEST_ASSERT_TRUE(cameraCodec::applyKeyValue(s, "orientation", "rotate180"));
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(camera::Orientation::Rotate180),
                            static_cast<uint8_t>(s.orientation));
}

void testApplyKeyValueRejectsAndLeavesUnchanged() {
    camera::Settings s = defaults();

    TEST_ASSERT_FALSE(cameraCodec::applyKeyValue(s, "shutter_speed", "fast"));  // unknown key
    TEST_ASSERT_FALSE(cameraCodec::applyKeyValue(s, "light_frequency", "hz99"));
    TEST_ASSERT_FALSE(cameraCodec::applyKeyValue(s, "exposure_bias", "9"));
    // A rejected pair must not have partially mutated the struct.
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(camera::LightFrequency::Hz50),
                            static_cast<uint8_t>(s.lightFrequency));
    TEST_ASSERT_EQUAL_INT8(0, s.exposureBias);
}

// --- CSV ------------------------------------------------------------------

void testFormatCsvShape() {
    char buf[cameraCodec::CSV_BUF_SIZE];
    const size_t n = cameraCodec::formatCsv(defaults(), buf, sizeof(buf));
    TEST_ASSERT_GREATER_THAN_UINT32(0, static_cast<uint32_t>(n));
    TEST_ASSERT_EQUAL_UINT32(static_cast<uint32_t>(strlen(buf)), static_cast<uint32_t>(n));

    TEST_ASSERT_NOT_NULL(strstr(buf, "light_frequency=hz50"));
    TEST_ASSERT_NOT_NULL(strstr(buf, "exposure_bias=0"));
    TEST_ASSERT_NOT_NULL(strstr(buf, "low_light=auto"));
    TEST_ASSERT_NOT_NULL(strstr(buf, "orientation=normal"));
    TEST_ASSERT_NOT_NULL(strstr(buf, "sensor="));
    TEST_ASSERT_NOT_NULL(strstr(buf, "resolution="));
    TEST_ASSERT_NOT_NULL(strstr(buf, "jpeg_quality="));

    // The token is split on "," then "=", so no VALUE may contain either.
    TEST_ASSERT_NULL(strstr(buf, ",,"));
    TEST_ASSERT_NULL(strstr(buf, "=="));
}

// A truncated csv would parse as a settings change on the app side, so a buffer
// that cannot hold the whole payload must yield nothing at all.
void testFormatCsvRefusesToTruncate() {
    char tiny[16];
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(cameraCodec::formatCsv(defaults(), tiny, sizeof(tiny))));
    TEST_ASSERT_EQUAL_STRING("", tiny);

    TEST_ASSERT_EQUAL_UINT32(0,
                             static_cast<uint32_t>(cameraCodec::formatCsv(defaults(), nullptr, 0)));
}

// The declared buffer must actually fit the longest payload the vocabulary can
// produce: longest tokens in every field, widest resolution, two-digit quality.
void testCsvBufferIsBigEnough() {
    camera::Settings widest = {camera::LightFrequency::Hz50, -2, camera::LowLight::Auto,
                               camera::Orientation::Rotate180};
    char buf[cameraCodec::CSV_BUF_SIZE];
    TEST_ASSERT_GREATER_THAN_UINT32(
        0, static_cast<uint32_t>(cameraCodec::formatCsv(widest, buf, sizeof(buf))));
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testLightFrequencyTokens);
    RUN_TEST(testLowLightTokens);
    RUN_TEST(testOrientationTokens);
    RUN_TEST(testEveryValueRoundTrips);
    RUN_TEST(testUnknownTokensRejected);
    RUN_TEST(testExposureBiasBounds);
    RUN_TEST(testApplyKeyValue);
    RUN_TEST(testApplyKeyValueRejectsAndLeavesUnchanged);
    RUN_TEST(testFormatCsvShape);
    RUN_TEST(testFormatCsvRefusesToTruncate);
    RUN_TEST(testCsvBufferIsBigEnough);
    UNITY_END();
}

void loop() { delay(1000); }
