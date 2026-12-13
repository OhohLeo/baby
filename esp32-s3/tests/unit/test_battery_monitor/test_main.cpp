#include <Arduino.h>
#include <unity.h>

#include "BatteryMonitor.h"
static unsigned reads = 0;
static bool readBattery(battery::Reading& r) {
    ++reads;
    r = {true, 3920, true};
    return true;
}
void testCachedSnapshotDoesNotReadHardware() {
    batteryMonitor::begin(true, true, 0, readBattery);
    batteryMonitor::tick(0, false);
    batteryMonitor::tick(1000, false);
    const auto count = reads;
    for (unsigned i = 0; i < 100; ++i) {
        const auto value = batteryMonitor::snapshot();
        TEST_ASSERT_EQUAL(3920, value.voltageMv);
        TEST_ASSERT_EQUAL(static_cast<int>(battery::State::Charging),
                          static_cast<int>(value.state));
    }
    TEST_ASSERT_EQUAL(count, reads);
}
void setUp() {}
void tearDown() {}
void setup() {
    delay(1000);
    UNITY_BEGIN();
    RUN_TEST(testCachedSnapshotDoesNotReadHardware);
    UNITY_END();
}
void loop() {}
