#include <Arduino.h>
#include <unity.h>

#include "BatteryModel.h"

void test_battery_wire_and_estimation() {
    uint16_t mv = 0;
    TEST_ASSERT_FALSE(battery::adcToMillivolts(1024, mv));
    TEST_ASSERT_TRUE(battery::adcToMillivolts(413, mv));
    TEST_ASSERT_EQUAL(4110, mv);
    battery::Model model{};
    battery::Snapshot value;
    for (uint32_t t = 0; t <= 32000; t += 1000)
        value = battery::observe(model, {true, 4200, false}, t);
    TEST_ASSERT_EQUAL(static_cast<int>(battery::State::FullEstimated),
                      static_cast<int>(value.state));
    char token[21];
    TEST_ASSERT_TRUE(battery::formatToken(value, token, sizeof(token)));
    TEST_ASSERT_EQUAL_STRING("BATTERY:4200,100,F", token);
    value = battery::unpack(battery::pack(battery::unknown()));
    TEST_ASSERT_EQUAL(-1, value.voltageMv);
    value = battery::unpack(battery::pack({3920, 72, battery::State::Unknown}));
    TEST_ASSERT_EQUAL(3920, value.voltageMv);
    TEST_ASSERT_EQUAL(72, value.levelPct);
    TEST_ASSERT_EQUAL(static_cast<int>(battery::State::Unknown), static_cast<int>(value.state));
}
void setUp() {}
void tearDown() {}
void setup() {
    delay(2000);
    UNITY_BEGIN();
    RUN_TEST(test_battery_wire_and_estimation);
    UNITY_END();
}
void loop() {}
