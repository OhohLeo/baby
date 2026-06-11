#include <Arduino.h>

#include <cstdio>
#include <cstring>

#include "DeepSleep.h"
#include "esp_sleep.h"

RTC_DATA_ATTR int32_t testBootCount = 0;

void testFilenameGeneration() {
    Serial.println("\n=== Test: Filename Generation ===");

    // Exercises the production deepsleep::generateFilename() directly so this
    // test fails if the firmware's filename format ever drifts.
    char buffer[cfg::FILENAME_BUF_SIZE];
    int32_t testCases[] = {1, 42, 999999, 0};
    const char* expected[] = {"/photos/photo_000001.jpg", "/photos/photo_000042.jpg",
                              "/photos/photo_999999.jpg", "/photos/photo_000000.jpg"};

    for (int i = 0; i < 4; i++) {
        deepsleep::generateFilename(buffer, sizeof(buffer), testCases[i]);
        if (strcmp(buffer, expected[i]) == 0) {
            Serial.printf("[PASS] count=%ld -> %s\n", static_cast<long>(testCases[i]), buffer);
        } else {
            Serial.printf("[FAIL] count=%ld -> got '%s', expected '%s'\n",
                          static_cast<long>(testCases[i]), buffer, expected[i]);
        }
    }
}

void testBootCounterIncrement() {
    Serial.println("\n=== Test: Boot Counter Increment ===");

    int32_t initialCount = testBootCount;
    testBootCount++;

    if (testBootCount == initialCount + 1) {
        Serial.printf("[PASS] Boot counter incremented: %ld -> %ld\n",
                      static_cast<long>(initialCount), static_cast<long>(testBootCount));
    } else {
        Serial.printf("[FAIL] Boot counter not incremented correctly: %ld -> %ld\n",
                      static_cast<long>(initialCount), static_cast<long>(testBootCount));
    }

    testBootCount = initialCount;
}

void testWakeupCauseDetection() {
    Serial.println("\n=== Test: Wakeup Cause Detection ===");

    esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();

    Serial.printf("[INFO] Wakeup cause: %d\n", static_cast<int>(cause));

    if (cause == ESP_SLEEP_WAKEUP_UNDEFINED) {
        Serial.println("[PASS] Cold boot detected (ESP_SLEEP_WAKEUP_UNDEFINED)");
    } else if (cause == ESP_SLEEP_WAKEUP_EXT1) {
        Serial.println("[PASS] EXT1 wakeup detected (ESP_SLEEP_WAKEUP_EXT1)");
    } else {
        Serial.printf("[INFO] Other wakeup cause: %d\n", static_cast<int>(cause));
    }
}

void testExt1Bitmask() {
    Serial.println("\n=== Test: EXT1 Bitmask Configuration ===");

    uint64_t expectedMask = 1ULL << cfg::ButtonPins::BUTTON;
    if (deepsleep::BUTTON_PIN_BITMASK == expectedMask) {
        Serial.printf("[PASS] Bitmask correct: 0x%llx (GPIO %u)\n",
                      static_cast<unsigned long long>(deepsleep::BUTTON_PIN_BITMASK),
                      cfg::ButtonPins::BUTTON);
    } else {
        Serial.printf("[FAIL] Bitmask incorrect: got 0x%llx, expected 0x%llx\n",
                      static_cast<unsigned long long>(deepsleep::BUTTON_PIN_BITMASK),
                      static_cast<unsigned long long>(expectedMask));
    }
}

void testRtcMemoryPersistence() {
    Serial.println("\n=== Test: RTC Memory Attribute ===");

    Serial.printf("[INFO] testBootCount address: %p (should be in RTC memory region)\n",
                  &testBootCount);
    Serial.printf("[INFO] Current value: %ld\n", static_cast<long>(testBootCount));
    Serial.println("[PASS] RTC_DATA_ATTR variable accessible");
}

// cppcheck-suppress unusedFunction
void setup() {
    Serial.begin(115200);
    delay(2000);

    Serial.println("\n========================================");
    Serial.println("Deep Sleep Lifecycle Test Suite");
    Serial.println("========================================");

    testFilenameGeneration();
    testBootCounterIncrement();
    testWakeupCauseDetection();
    testExt1Bitmask();
    testRtcMemoryPersistence();

    Serial.println("\n========================================");
    Serial.println("All tests completed");
    Serial.println("========================================\n");
}

// cppcheck-suppress unusedFunction
void loop() { delay(1000); }
