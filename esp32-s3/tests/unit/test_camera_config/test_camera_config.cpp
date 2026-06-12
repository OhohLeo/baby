#include <Arduino.h>
#include <unity.h>
#include "CameraHandler.h"
#include "Config.h"

void testMaxJpegSize() {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    TEST_ASSERT_EQUAL(1048576, cfg::MAX_JPEG_SIZE);
#else
    TEST_ASSERT_EQUAL(4096, cfg::MAX_JPEG_SIZE);
#endif
}

void testCameraSensorFlag() {
    // Verify the compiled CAMERA_SENSOR flag selects the matching backend by
    // checking the profile name it reports, rather than asserting a constant.
    camera::init();
    const char* name = camera::profileName();
    TEST_ASSERT_NOT_NULL(name);
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
#if CAMERA_SENSOR == OV5640
    TEST_ASSERT_EQUAL_STRING("OV5640", name);
#elif CAMERA_SENSOR == OV3660
    TEST_ASSERT_EQUAL_STRING("OV3660", name);
#else
    TEST_ASSERT_EQUAL_STRING("OV2640", name);
#endif
#else
    TEST_ASSERT_EQUAL_STRING("SIMULATED", name);
#endif
}

void testCaptureResultSize() {
    TEST_ASSERT_LESS_OR_EQUAL(16, sizeof(camera::CaptureResult));
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testMaxJpegSize);
    RUN_TEST(testCameraSensorFlag);
    RUN_TEST(testCaptureResultSize);
    UNITY_END();
}

void loop() {
    delay(1000);
}
