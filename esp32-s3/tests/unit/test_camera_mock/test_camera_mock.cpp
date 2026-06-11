#include <Arduino.h>

#include <cstdio>
#include <cstring>

#include "CameraHandler.h"

void testMockJpegStructure() {
    Serial.println("\n=== Test: Mock JPEG Structure ===");

    camera::CaptureResult result = camera::capture();
    if (!result.valid) {
        Serial.println("[FAIL] capture() returned invalid result");
        camera::release();
        return;
    }

    if (result.length < 2) {
        Serial.println("[FAIL] JPEG too small");
        camera::release();
        return;
    }

    if (result.data[0] == 0xFF && result.data[1] == 0xD8) {
        Serial.println("[PASS] JPEG starts with SOI marker (0xFF 0xD8)");
    } else {
        Serial.printf("[FAIL] JPEG does not start with SOI marker (got 0x%02X 0x%02X)\n",
                      result.data[0], result.data[1]);
    }

    if (result.data[result.length - 2] == 0xFF && result.data[result.length - 1] == 0xD9) {
        Serial.println("[PASS] JPEG ends with EOI marker (0xFF 0xD9)");
    } else {
        Serial.printf("[FAIL] JPEG does not end with EOI marker (got 0x%02X 0x%02X)\n",
                      result.data[result.length - 2], result.data[result.length - 1]);
    }

    camera::release();
}

void testMockJpegSize() {
    Serial.println("\n=== Test: Mock JPEG Size ===");

    camera::CaptureResult result = camera::capture();
    if (!result.valid) {
        Serial.println("[FAIL] capture() returned invalid result");
        camera::release();
        return;
    }

    Serial.printf("Mock JPEG size: %zu bytes\n", result.length);
    if (result.length > 0 && result.length < 1000) {
        Serial.println("[PASS] Mock JPEG size is reasonable");
    } else {
        Serial.println("[FAIL] Mock JPEG size is unexpected");
    }

    camera::release();
}

void testMockProfileName() {
    Serial.println("\n=== Test: Mock Profile Name ===");

    const char* name = camera::profileName();
    if (name != nullptr && strcmp(name, "SIMULATED") == 0) {
        Serial.println("[PASS] Profile name is 'SIMULATED'");
    } else {
        Serial.printf("[FAIL] Profile name is '%s', expected 'SIMULATED'\n", name ? name : "null");
    }
}

void setup() {
    Serial.begin(115200);
    while (!Serial) {
        delay(10);
    }

    Serial.println("\n========================================");
    Serial.println("Camera Mock Unit Tests");
    Serial.println("========================================");

    camera::init();
    testMockJpegStructure();
    testMockJpegSize();
    testMockProfileName();

    Serial.println("\n========================================");
    Serial.println("All tests completed");
    Serial.println("========================================");
}

void loop() {
    delay(1000);
}
