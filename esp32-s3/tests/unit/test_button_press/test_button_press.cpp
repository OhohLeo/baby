#include <Arduino.h>
#include <unity.h>

#include "ButtonPress.h"
#include "Config.h"

using buttonPress::PressPhase;

// Deterministic fake clock — tests drive `fakeNow` directly without real
// delay, so threshold / debounce logic is exercised instantly.
static uint32_t fakeNow = 0;
static uint32_t fakeNowFn() { return fakeNow; }

static void resetWithDefaults() {
    buttonPress::resetDefaultsForTest();
    buttonPress::setNowFnForTest(fakeNowFn);
    buttonPress::reset();
    fakeNow = 0;
}

void test_release_below_threshold_is_short() {
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    fakeNow = 500;
    // Still pressing, below threshold.
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(true)));
    // First release sample starts the debounce; not yet Short.
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(false)));
    // Sustained release for >= debounce window → Short exactly once.
    fakeNow = 520;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Short),
                      static_cast<int>(buttonPress::poll(false)));
    // After Short, state auto-resets to Idle and subsequent polls return Idle.
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(false)));
}

void test_threshold_1999_is_still_idle() {
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    fakeNow = 1999;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(true)));
}

void test_threshold_2000_fires_long_once() {
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    fakeNow = 2000;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
    // Long is sticky: subsequent polls keep returning Long until reset().
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(false)));
}

void test_long_press_well_past_threshold() {
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    fakeNow = 10000;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
}

void test_bounce_does_not_false_short() {
    // Brief jitter while the user is still pressing must not classify as
    // Short. We alternate held every 5 ms (way below the 20 ms debounce) for
    // 200 ms below the threshold, then sustain held until the threshold fires.
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    for (uint32_t i = 10; i < 210; i += 10) {
        fakeNow = i;
        bool jitterHeld = ((i / 10) % 2 == 0);
        // None of these polls should have classified Short yet.
        PressPhase phase = buttonPress::poll(jitterHeld);
        TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle), static_cast<int>(phase));
    }
    // Sustain held past the threshold.
    fakeNow = 2000;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
}

void test_re_release_after_release_debounce_extends_press() {
    // Press, half-release for less than debounce, re-press, then hold — the
    // re-press cancels the release debounce and the eventual hold must fire
    // Long, not Short.
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    fakeNow = 500;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(false)));  // start release
    fakeNow = 510;
    // Re-press before debounce elapses — must NOT classify Short.
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(true)));
    fakeNow = 2000;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
}

void test_reset_clears_state_to_idle() {
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    fakeNow = 5000;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
    buttonPress::reset();
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(true)));
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(false)));
}

void test_threshold_overridable_for_test() {
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(100);
    buttonPress::setDebounceMsForTest(5);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    fakeNow = 50;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(true)));
    fakeNow = 100;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
}

void test_begin_with_not_held_is_idle() {
    resetWithDefaults();
    buttonPress::setThresholdMsForTest(2000);
    buttonPress::setDebounceMsForTest(20);

    fakeNow = 0;
    buttonPress::begin(/*held=*/false);
    fakeNow = 5000;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(true)));
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(false)));
}

// The other threshold tests inject their own value, so none of them would
// notice the shipped constant changing. This one pins the GESTURE the user
// actually performs: hold for 3 s to force Bluetooth back, and anything shorter
// is a capture. It deliberately does NOT call setThresholdMsForTest.
void test_shipped_threshold_is_three_seconds() {
    resetWithDefaults();

    TEST_ASSERT_EQUAL_UINT32(3000, cfg::BUTTON_LONG_PRESS_MS);

    fakeNow = 0;
    buttonPress::begin(/*held=*/true);
    // Just under: still a short press, and the caller captures a photo.
    fakeNow = cfg::BUTTON_LONG_PRESS_MS - 1;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Idle),
                      static_cast<int>(buttonPress::poll(true)));
    // On the threshold: Long fires. The comparison is `>=`, so 3 s exactly
    // already counts — the gesture is "3 s or longer", not "more than 3 s".
    fakeNow = cfg::BUTTON_LONG_PRESS_MS;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));

    // And it stays Long however long the user keeps holding: once the threshold
    // is crossed the phase is sticky, so a 10 s hold is still one long press
    // and never degrades into a Short on release.
    fakeNow = 10000;
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(true)));
    TEST_ASSERT_EQUAL(static_cast<int>(PressPhase::Long),
                      static_cast<int>(buttonPress::poll(false)));
}

void setUp(void) {}
void tearDown(void) {
    // Each test starts clean via resetWithDefaults(). tearDown restores
    // production defaults in case the last test set custom values.
    buttonPress::resetDefaultsForTest();
}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(test_release_below_threshold_is_short);
    RUN_TEST(test_threshold_1999_is_still_idle);
    RUN_TEST(test_threshold_2000_fires_long_once);
    RUN_TEST(test_long_press_well_past_threshold);
    RUN_TEST(test_bounce_does_not_false_short);
    RUN_TEST(test_re_release_after_release_debounce_extends_press);
    RUN_TEST(test_reset_clears_state_to_idle);
    RUN_TEST(test_threshold_overridable_for_test);
    RUN_TEST(test_begin_with_not_held_is_idle);
    RUN_TEST(test_shipped_threshold_is_three_seconds);
    UNITY_END();
}

void loop() { delay(1000); }