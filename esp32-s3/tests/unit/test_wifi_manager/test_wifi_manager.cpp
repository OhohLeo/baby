#include <Arduino.h>
#include <unity.h>
#include "WifiManager.h"

void testWifiModeEnum() {
    TEST_ASSERT_EQUAL(0, static_cast<uint8_t>(wifiManager::WifiMode::IDLE));
    TEST_ASSERT_EQUAL(1, static_cast<uint8_t>(wifiManager::WifiMode::STA));
    TEST_ASSERT_EQUAL(2, static_cast<uint8_t>(wifiManager::WifiMode::AP));
    TEST_ASSERT_EQUAL(3, static_cast<uint8_t>(wifiManager::WifiMode::HOTSPOT));
}

void testInitialMode() {
    wifiManager::WifiMode mode = wifiManager::getMode();
    TEST_ASSERT_EQUAL(wifiManager::WifiMode::IDLE, mode);
}

void testGetRSSIWhenIdle() {
    int rssi = wifiManager::getRSSI();
    TEST_ASSERT_EQUAL(0, rssi);
}

void testGetSSIDWhenIdle() {
    String ssid = wifiManager::getSSID();
    TEST_ASSERT_EQUAL_STRING("", ssid.c_str());
}

void testGetIPAddressWhenIdle() {
    String ip = wifiManager::getIPAddress();
    TEST_ASSERT_EQUAL_STRING("0.0.0.0", ip.c_str());
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(testWifiModeEnum);
    RUN_TEST(testInitialMode);
    RUN_TEST(testGetRSSIWhenIdle);
    RUN_TEST(testGetSSIDWhenIdle);
    RUN_TEST(testGetIPAddressWhenIdle);
    UNITY_END();
}

void loop() {
    delay(1000);
}
