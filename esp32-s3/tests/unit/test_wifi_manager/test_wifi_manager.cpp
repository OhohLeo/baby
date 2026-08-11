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

// ---------------------------------------------------------------------------
// buildNetworksCsv — pure, off-hardware formatter
// (feature: smart-wifi-provisioning, contracts/ble/gatt-profile.yaml lines
// 77-92). Joins deduped/RSSI-ordered SSIDs into a single comma-joined list,
// truncated to fit exactly one notification.
// ---------------------------------------------------------------------------

void testBuildNetworksCsvInOrderJoin() {
    String ssids[3] = {String("a"), String("b"), String("c")};
    String out = wifiManager::buildNetworksCsv(ssids, 3, 100);
    TEST_ASSERT_EQUAL_STRING("a,b,c", out.c_str());
}

void testBuildNetworksCsvStopsAtBudgetNoTrailingComma() {
    // "a" + "," + "verylongssid" needs 1+1+12 = 14 bytes; budget of 8 fits
    // "a" only (1 byte); "verylongssid" would need 1+12 = 13 > 8 -> break.
    String ssids[2] = {String("a"), String("verylongssid")};
    String out = wifiManager::buildNetworksCsv(ssids, 2, 8);
    TEST_ASSERT_EQUAL_STRING("a", out.c_str());
}

void testBuildNetworksCsvEmptyInputNull() {
    String out = wifiManager::buildNetworksCsv(nullptr, 3, 100);
    TEST_ASSERT_EQUAL_STRING("", out.c_str());
}

void testBuildNetworksCsvEmptyInputZeroCount() {
    String ssids[1] = {String("a")};
    String out = wifiManager::buildNetworksCsv(ssids, 0, 100);
    TEST_ASSERT_EQUAL_STRING("", out.c_str());
}

void testBuildNetworksCsvSingleSsidLongerThanBudget() {
    // The SSID cannot fit at all — report an empty list (the user re-scans
    // or uses the SoftAP fallback) per esp32_spec.md §4.2.
    String ssids[1] = {String("toolong")};
    String out = wifiManager::buildNetworksCsv(ssids, 1, 4);
    TEST_ASSERT_EQUAL_STRING("", out.c_str());
}

void testBuildNetworksCsvSsidExactlyFitsBudget() {
    // "a,b" needs 3 bytes; budget exactly 3 must include it (no off-by-one).
    String ssids[2] = {String("a"), String("b")};
    String out = wifiManager::buildNetworksCsv(ssids, 2, 3);
    TEST_ASSERT_EQUAL_STRING("a,b", out.c_str());
}

void testTransportKindIdleByDefault() {
    TEST_ASSERT_EQUAL_STRING("idle", wifiManager::transportKind());
}

void testProvisioningStrategyDefaultsToRejoinFirst() {
    // Fresh NVS (or unset key) → rejoin_first. Unit env has no prior write.
    TEST_ASSERT_EQUAL(wifiManager::ProvisioningStrategy::REJOIN_FIRST,
                      wifiManager::getProvisioningStrategy());
    TEST_ASSERT_EQUAL_STRING("rejoin_first", wifiManager::provisioningStrategyString());
}

void testProvisioningStrategyRoundTrip() {
    TEST_ASSERT_TRUE(wifiManager::setProvisioningStrategy("scan_first"));
    TEST_ASSERT_EQUAL(wifiManager::ProvisioningStrategy::SCAN_FIRST,
                      wifiManager::getProvisioningStrategy());
    TEST_ASSERT_EQUAL_STRING("scan_first", wifiManager::provisioningStrategyString());

    TEST_ASSERT_TRUE(wifiManager::setProvisioningStrategy("rejoin_first"));
    TEST_ASSERT_EQUAL(wifiManager::ProvisioningStrategy::REJOIN_FIRST,
                      wifiManager::getProvisioningStrategy());
}

void testProvisioningStrategyRejectsUnknown() {
    // Seed a known value, then reject — mode must stay unchanged.
    TEST_ASSERT_TRUE(wifiManager::setProvisioningStrategy("rejoin_first"));
    TEST_ASSERT_FALSE(wifiManager::setProvisioningStrategy("bogus"));
    TEST_ASSERT_EQUAL_STRING("rejoin_first", wifiManager::provisioningStrategyString());
}

// ---------------------------------------------------------------------------
// SoftAP lifecycle. `deadlineReached` is pure and is the ONLY deadline
// comparison in the AP idle / teardown-grace / sleep-stagger chain, so its
// rollover behaviour is worth pinning here rather than discovering it 49.7 days
// into a deployment. The remaining cases assert the idle-mode contract: nothing
// in this API may arm state or touch the radio while no AP is up.
// ---------------------------------------------------------------------------

void testDeadlineNotReachedBefore() {
    TEST_ASSERT_FALSE(wifiManager::deadlineReached(1000, 2000));
}

void testDeadlineReachedExactlyOnDeadline() {
    TEST_ASSERT_TRUE(wifiManager::deadlineReached(2000, 2000));
}

void testDeadlineReachedAfter() {
    TEST_ASSERT_TRUE(wifiManager::deadlineReached(2001, 2000));
}

void testDeadlineReachedAcrossMillisRollover() {
    // now has wrapped past the deadline: 0x10 - 0xFFFFFFF0 == 0x20 as a signed
    // difference, so the deadline IS reached. A naive `now > deadline` reports
    // false here and would hold the AP (and the device) up for ~49 days.
    TEST_ASSERT_TRUE(wifiManager::deadlineReached(0x10, 0xFFFFFFF0));
}

void testDeadlineNotReachedJustBeforeRollover() {
    TEST_ASSERT_FALSE(wifiManager::deadlineReached(0xFFFFFFF0, 0x10));
}

void testTickSoftApReportsNoApWhenIdle() {
    TEST_ASSERT_EQUAL(wifiManager::ApTick::NoAp, wifiManager::tickSoftAp());
}

void testStopSoftApFalseWhenNotAp() {
    TEST_ASSERT_FALSE(wifiManager::stopSoftAp());
}

void testNoteApActivityIsNoOpWhenIdle() {
    // No AP → no deadline armed, so the next tick must still say NoAp (an armed
    // deadline would make a later AP-less tick claim Expired).
    wifiManager::noteApActivity();
    TEST_ASSERT_EQUAL(wifiManager::ApTick::NoAp, wifiManager::tickSoftAp());
}

void testIsSoftApActiveFalseWhenIdle() {
    TEST_ASSERT_FALSE(wifiManager::isSoftApActive());
}

void testSoftApStationCountZeroWhenIdle() {
    TEST_ASSERT_EQUAL_UINT8(0, wifiManager::softApStationCount());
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
    // buildNetworksCsv (pure formatter, off-hardware)
    RUN_TEST(testBuildNetworksCsvInOrderJoin);
    RUN_TEST(testBuildNetworksCsvStopsAtBudgetNoTrailingComma);
    RUN_TEST(testBuildNetworksCsvEmptyInputNull);
    RUN_TEST(testBuildNetworksCsvEmptyInputZeroCount);
    RUN_TEST(testBuildNetworksCsvSingleSsidLongerThanBudget);
    RUN_TEST(testBuildNetworksCsvSsidExactlyFitsBudget);
    // v2 transport + provisioning_strategy
    RUN_TEST(testTransportKindIdleByDefault);
    RUN_TEST(testProvisioningStrategyDefaultsToRejoinFirst);
    RUN_TEST(testProvisioningStrategyRoundTrip);
    RUN_TEST(testProvisioningStrategyRejectsUnknown);
    // SoftAP lifecycle (deadlineReached is pure; the rest pin the idle contract)
    RUN_TEST(testDeadlineNotReachedBefore);
    RUN_TEST(testDeadlineReachedExactlyOnDeadline);
    RUN_TEST(testDeadlineReachedAfter);
    RUN_TEST(testDeadlineReachedAcrossMillisRollover);
    RUN_TEST(testDeadlineNotReachedJustBeforeRollover);
    RUN_TEST(testTickSoftApReportsNoApWhenIdle);
    RUN_TEST(testStopSoftApFalseWhenNotAp);
    RUN_TEST(testNoteApActivityIsNoOpWhenIdle);
    RUN_TEST(testIsSoftApActiveFalseWhenIdle);
    RUN_TEST(testSoftApStationCountZeroWhenIdle);
    UNITY_END();
}

void loop() {
    delay(1000);
}
