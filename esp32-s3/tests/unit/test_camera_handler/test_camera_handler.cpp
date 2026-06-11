#include <Arduino.h>

#include <cstdio>
#include <cstring>

#include "CameraHandler.h"

void testCameraInit() {
    Serial.println("\n=== Test: Camera Init ===");

    bool result = camera::init();
    if (result) {
        Serial.println("[PASS] camera::init() returned true");
    } else {
        Serial.println("[FAIL] camera::init() returned false");
    }
}

void testCameraCapture() {
    Serial.println("\n=== Test: Camera Capture ===");

    camera::CaptureResult result = camera::capture();
    if (result.valid) {
        Serial.println("[PASS] camera::capture() returned valid result");
    } else {
        Serial.println("[FAIL] camera::capture() returned invalid result");
    }

    if (result.data != nullptr) {
        Serial.println("[PASS] result.data is not null");
    } else {
        Serial.println("[FAIL] result.data is null");
    }

    if (result.length > 0) {
        Serial.printf("[PASS] result.length > 0 (%zu bytes)\n", result.length);
    } else {
        Serial.println("[FAIL] result.length is 0");
    }

    camera::release();
}

void testCameraRelease() {
    Serial.println("\n=== Test: Camera Release ===");

    camera::capture();
    camera::release();
    Serial.println("[PASS] camera::release() completed without crash");

    camera::release();
    Serial.println("[PASS] double camera::release() completed without crash");
}

void testCameraProfileName() {
    Serial.println("\n=== Test: Camera Profile Name ===");

    const char* name = camera::profileName();
    if (name != nullptr) {
        Serial.printf("[PASS] camera::profileName() returned '%s'\n", name);
    } else {
        Serial.println("[FAIL] camera::profileName() returned null");
    }
}

void setup() {
    Serial.begin(115200);
    while (!Serial) {
        delay(10);
    }

    Serial.println("\n========================================");
    Serial.println("CameraHandler Unit Tests");
    Serial.println("========================================");

    testCameraInit();
    testCameraCapture();
    testCameraRelease();
    testCameraProfileName();

    Serial.println("\n========================================");
    Serial.println("All tests completed");
    Serial.println("========================================\n");
}

void loop() {
    delay(1000);
}
