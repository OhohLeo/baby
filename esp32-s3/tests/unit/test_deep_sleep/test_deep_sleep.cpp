#include <Arduino.h>
#include <unity.h>
#include <cstring>
#include "DeepSleep.h"
#include "esp_sleep.h"

RTC_DATA_ATTR int32_t testBootCount = 0;

void testFilenameGeneration() {
    char buffer[cfg::FILENAME_BUF_SIZE];

    deepsleep::generateFilename(buffer, sizeof(buffer), 1);
    TEST_ASSERT_EQUAL_STRING("/photos/photo_000001.jpg", buffer);

    deepsleep::generateFilename(buffer, sizeof(buffer), 42);
    TEST_ASSERT_EQUAL_STRING("/photos/photo_000042.jpg", buffer);

    deepsleep::generateFilename(buffer, sizeof(buffer), 999999);
    TEST_ASSERT_EQUAL_STRING("/photos/photo_999999.jpg", buffer);

    deepsleep::generateFilename(buffer, sizeof(buffer), 0);
    TEST_ASSERT_EQUAL_STRING("/photos/photo_000000.jpg", buffer);
}

void testBootCounterIncrement() {
    int32_t initialCount = testBootCount;
    testBootCount++;
    TEST_ASSERT_EQUAL(initialCount + 1, testBootCount);
    testBootCount = initialCount;
}

void testWakeupCauseDetection() {
    // A unit-test run is a fresh power-on / reset, so the cause must be the
    // cold-boot sentinel. EXT1 only appears after a button wake from deep sleep.
    esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
    TEST_ASSERT_EQUAL_INT(ESP_SLEEP_WAKEUP_UNDEFINED, cause);
}

void testExt1Bitmask() {
    uint64_t expectedMask = 1ULL << cfg::ButtonPins::BUTTON;
    TEST_ASSERT_EQUAL_HEX64(expectedMask, deepsleep::BUTTON_PIN_BITMASK);
}

void testRtcMemoryPersistence() {
    // Persistence across deep sleep can't be exercised in a single run, but we
    // can at least confirm the RTC_DATA_ATTR variable is writable/readable.
    int32_t saved = testBootCount;
    testBootCount = 0x5A5A;
    TEST_ASSERT_EQUAL_INT32(0x5A5A, testBootCount);
    testBootCount = saved;
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(testFilenameGeneration);
    RUN_TEST(testBootCounterIncrement);
    RUN_TEST(testWakeupCauseDetection);
    RUN_TEST(testExt1Bitmask);
    RUN_TEST(testRtcMemoryPersistence);
    UNITY_END();
}

void loop() {
    delay(1000);
}
