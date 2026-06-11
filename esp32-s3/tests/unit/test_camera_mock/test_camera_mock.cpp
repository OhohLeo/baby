#include <Arduino.h>
#include <unity.h>
#include <cstring>
#include "CameraHandler.h"

void testMockJpegStructure() {
    camera::CaptureResult result = camera::capture();
    TEST_ASSERT_TRUE(result.valid);
    TEST_ASSERT_GREATER_OR_EQUAL(2, result.length);
    TEST_ASSERT_EQUAL_HEX8(0xFF, result.data[0]);
    TEST_ASSERT_EQUAL_HEX8(0xD8, result.data[1]);
    TEST_ASSERT_EQUAL_HEX8(0xFF, result.data[result.length - 2]);
    TEST_ASSERT_EQUAL_HEX8(0xD9, result.data[result.length - 1]);
    camera::release();
}

void testMockJpegSize() {
    camera::CaptureResult result = camera::capture();
    TEST_ASSERT_TRUE(result.valid);
    TEST_ASSERT_GREATER_THAN(0, result.length);
    TEST_ASSERT_LESS_THAN(1000, result.length);
    camera::release();
}

void testMockProfileName() {
    const char* name = camera::profileName();
    TEST_ASSERT_NOT_NULL(name);
    TEST_ASSERT_EQUAL_STRING("SIMULATED", name);
}

void setUp(void) { camera::init(); }
void tearDown(void) { camera::release(); }

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testMockJpegStructure);
    RUN_TEST(testMockJpegSize);
    RUN_TEST(testMockProfileName);
    UNITY_END();
}

void loop() {
    delay(1000);
}
