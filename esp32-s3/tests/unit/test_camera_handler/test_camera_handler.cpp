#include <Arduino.h>
#include <unity.h>
#include "CameraHandler.h"

void testCameraInit() {
    TEST_ASSERT_TRUE(camera::init());
}

void testCameraCapture() {
    camera::CaptureResult result = camera::capture();
    TEST_ASSERT_TRUE(result.valid);
    TEST_ASSERT_NOT_NULL(result.data);
    TEST_ASSERT_GREATER_THAN(0, result.length);
    camera::release();
}

void testCameraRelease() {
    camera::capture();
    camera::release();
    camera::release();
}

void testCameraProfileName() {
    const char* name = camera::profileName();
    TEST_ASSERT_NOT_NULL(name);
}

void setUp(void) { camera::init(); }
void tearDown(void) { camera::release(); }

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testCameraInit);
    RUN_TEST(testCameraCapture);
    RUN_TEST(testCameraRelease);
    RUN_TEST(testCameraProfileName);
    UNITY_END();
}

void loop() {
    delay(1000);
}
