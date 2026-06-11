#include <Arduino.h>
#include "Config.h"

static int lastButtonState = HIGH;
static int currentButtonState = HIGH;
static unsigned long lastDebounceTime = 0;
static unsigned long pressCount = 0;
static unsigned long lastPressTime = 0;

void testDebounceLogic() {
    int reading = digitalRead(cfg::ButtonPins::BUTTON);

    if (reading != lastButtonState) {
        lastDebounceTime = millis();
    }

    if ((millis() - lastDebounceTime) > cfg::Timing::DEBOUNCE_DELAY_MS) {
        if (reading != currentButtonState) {
            currentButtonState = reading;
            if (currentButtonState == LOW) {
                pressCount++;
                unsigned long now = millis();
                unsigned long interval = now - lastPressTime;
                lastPressTime = now;
                Serial.printf("[%lu] [INFO] Press #%lu detected (interval: %lums)\n",
                              now, pressCount, interval);
            }
        }
    }

    lastButtonState = reading;
}

void testLoopTiming() {
    static unsigned long lastTimingCheck = 0;
    static unsigned long loopCount = 0;
    unsigned long now = millis();

    loopCount++;
    if (now - lastTimingCheck >= 1000) {
        Serial.printf("[%lu] [INFO] Loop rate: %lu Hz\n", now, loopCount);
        if (loopCount > 1000) {
            Serial.println("[PASS] Loop execution time < 1ms");
        } else {
            Serial.println("[WARN] Loop execution time may exceed 1ms target");
        }
        loopCount = 0;
        lastTimingCheck = now;
    }
}

void setup() {
    Serial.begin(115200);
    delay(1000);
    Serial.println("\n========================================");
    Serial.println("Button Debouncing Test Suite");
    Serial.println("========================================\n");

    pinMode(cfg::ButtonPins::BUTTON, INPUT_PULLUP);
    Serial.printf("[%lu] [INFO] Button configured on GPIO %u\n", millis(), cfg::ButtonPins::BUTTON);
    Serial.printf("[%lu] [INFO] Debounce delay: %ums\n", millis(), cfg::Timing::DEBOUNCE_DELAY_MS);
    Serial.println("[INFO] Press the button to test debouncing...\n");
}

void loop() {
    testDebounceLogic();
    testLoopTiming();
}
