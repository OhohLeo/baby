#include <Arduino.h>

#include <cstdio>

#include "CameraHandler.h"
#include "Config.h"

void testMaxJpegSize() {
    Serial.println("\n=== Test: MAX_JPEG_SIZE Configuration ===");

    Serial.printf("MAX_JPEG_SIZE: %zu bytes\n", cfg::MAX_JPEG_SIZE);

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    if (cfg::MAX_JPEG_SIZE == 262144) {
        Serial.println("[PASS] MAX_JPEG_SIZE is 256 KB for real camera");
    } else {
        Serial.printf("[FAIL] MAX_JPEG_SIZE is %zu, expected 262144 for real camera\n",
                      cfg::MAX_JPEG_SIZE);
    }
#else
    if (cfg::MAX_JPEG_SIZE == 4096) {
        Serial.println("[PASS] MAX_JPEG_SIZE is 4 KB for mock/simulation");
    } else {
        Serial.printf("[FAIL] MAX_JPEG_SIZE is %zu, expected 4096 for mock/simulation\n",
                      cfg::MAX_JPEG_SIZE);
    }
#endif
}

void testCameraSensorFlag() {
    Serial.println("\n=== Test: CAMERA_SENSOR Flag ===");

#if defined(CAMERA_SENSOR)
#if CAMERA_SENSOR == WOKWI_SIMULATION
    Serial.println("[PASS] CAMERA_SENSOR is WOKWI_SIMULATION");
#elif CAMERA_SENSOR == OV2640
    Serial.println("[PASS] CAMERA_SENSOR is OV2640");
#elif CAMERA_SENSOR == OV5640
    Serial.println("[PASS] CAMERA_SENSOR is OV5640");
#else
    Serial.println("[FAIL] CAMERA_SENSOR has unexpected value");
#endif
#else
    Serial.println("[PASS] CAMERA_SENSOR is not defined (default mock)");
#endif
}

void testCaptureResultSize() {
    Serial.println("\n=== Test: CaptureResult Struct Size ===");

    Serial.printf("sizeof(CaptureResult): %zu bytes\n", sizeof(camera::CaptureResult));
    if (sizeof(camera::CaptureResult) <= 16) {
        Serial.println("[PASS] CaptureResult size is reasonable");
    } else {
        Serial.println("[FAIL] CaptureResult size is unexpectedly large");
    }
}

void setup() {
    Serial.begin(115200);
    while (!Serial) {
        delay(10);
    }

    Serial.println("\n========================================");
    Serial.println("Camera Config Unit Tests");
    Serial.println("========================================");

    testMaxJpegSize();
    testCameraSensorFlag();
    testCaptureResultSize();

    Serial.println("\n========================================");
    Serial.println("All tests completed");
    Serial.println("========================================");
}

void loop() {
    delay(1000);
}
