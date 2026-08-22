#include <Arduino.h>
#include <unity.h>

#include "BootConfig.h"

// parse() is a pure function (no SD) — this suite is the fail-safe matrix:
// every invalid document must come back false so load() falls through to the
// stock boot.

void testParseValidWifiSta() {
    bootConfig::Config out;
    TEST_ASSERT_TRUE(bootConfig::parse(
        R"({"version":1,"mode":"wifi_sta","wifi":{"ssid":"Home","password":"secret"}})", out));
    TEST_ASSERT_EQUAL(static_cast<int>(bootConfig::Mode::WifiSta), static_cast<int>(out.mode));
    TEST_ASSERT_EQUAL_STRING("Home", out.ssid);
    TEST_ASSERT_EQUAL_STRING("secret", out.password);
}

void testParseValidHotspot() {
    // `hotspot` carries the same credentials shape as `wifi_sta` — it is the
    // bench path for HOTSPOT mode with no phone in the loop.
    bootConfig::Config out;
    TEST_ASSERT_TRUE(bootConfig::parse(
        R"({"version":1,"mode":"hotspot","wifi":{"ssid":"MyPhone","password":"pw"}})", out));
    TEST_ASSERT_EQUAL(static_cast<int>(bootConfig::Mode::Hotspot), static_cast<int>(out.mode));
    TEST_ASSERT_EQUAL_STRING("MyPhone", out.ssid);
}

void testParseHotspotRejectsMissingSsid() {
    bootConfig::Config out;
    TEST_ASSERT_FALSE(bootConfig::parse(R"({"version":1,"mode":"hotspot"})", out));
}

void testParseValidBle() {
    bootConfig::Config out;
    TEST_ASSERT_TRUE(bootConfig::parse(R"({"version":1,"mode":"ble"})", out));
    TEST_ASSERT_EQUAL(static_cast<int>(bootConfig::Mode::Ble), static_cast<int>(out.mode));
}

void testParseRejectsMalformedJson() {
    bootConfig::Config out;
    TEST_ASSERT_FALSE(bootConfig::parse(R"({"version":1,"mode":)", out));
    TEST_ASSERT_EQUAL(static_cast<int>(bootConfig::Mode::None), static_cast<int>(out.mode));
}

void testParseRejectsWrongVersion() {
    bootConfig::Config out;
    TEST_ASSERT_FALSE(bootConfig::parse(R"({"version":2,"mode":"ble"})", out));
    TEST_ASSERT_FALSE(bootConfig::parse(R"({"mode":"ble"})", out));
}

void testParseRejectsUnknownMode() {
    bootConfig::Config out;
    TEST_ASSERT_FALSE(bootConfig::parse(R"({"version":1,"mode":"wifi_then_ble"})", out));
    TEST_ASSERT_FALSE(bootConfig::parse(R"({"version":1})", out));
}

void testParseRejectsWifiStaWithoutSsid() {
    bootConfig::Config out;
    TEST_ASSERT_FALSE(bootConfig::parse(R"({"version":1,"mode":"wifi_sta"})", out));
    TEST_ASSERT_FALSE(
        bootConfig::parse(R"({"version":1,"mode":"wifi_sta","wifi":{"ssid":""}})", out));
}

void testParseRejectsOversizedFields() {
    bootConfig::Config out;
    // 33-char SSID (one over the 802.11 limit).
    TEST_ASSERT_FALSE(bootConfig::parse(
        R"({"version":1,"mode":"wifi_sta","wifi":{"ssid":"abcdefghijklmnopqrstuvwxyz0123456","password":"x"}})",
        out));
}

void testParseOpenNetworkPasswordOptional() {
    bootConfig::Config out;
    TEST_ASSERT_TRUE(
        bootConfig::parse(R"({"version":1,"mode":"wifi_sta","wifi":{"ssid":"Open"}})", out));
    TEST_ASSERT_EQUAL_STRING("", out.password);
}

void setup() {
    delay(2000);
    UNITY_BEGIN();
    RUN_TEST(testParseValidWifiSta);
    RUN_TEST(testParseValidHotspot);
    RUN_TEST(testParseHotspotRejectsMissingSsid);
    RUN_TEST(testParseValidBle);
    RUN_TEST(testParseRejectsMalformedJson);
    RUN_TEST(testParseRejectsWrongVersion);
    RUN_TEST(testParseRejectsUnknownMode);
    RUN_TEST(testParseRejectsWifiStaWithoutSsid);
    RUN_TEST(testParseRejectsOversizedFields);
    RUN_TEST(testParseOpenNetworkPasswordOptional);
    UNITY_END();
}

void loop() { delay(1000); }
