#include <Arduino.h>
#include <unity.h>

#include "CameraHandler.h"
#include "Config.h"

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
#include "esp_camera.h"  // framesize_t + the resolution[] table
#endif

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

void testCaptureResultSize() { TEST_ASSERT_LESS_OR_EQUAL(16, sizeof(camera::CaptureResult)); }

// The warm-up budget is what stops every photo being a cold first frame. It is
// also the whole cost of the feature, so pin the value: a silent bump straight
// to the capture path is exactly the regression this asserts against.
void testWarmupBudget() {
    TEST_ASSERT_EQUAL_UINT32(800, cfg::CAMERA_WARMUP_BUDGET_MS);
    // Worst case (a cold shutter press that beats the budget) the whole thing is
    // drained on the capture path, so it must leave a waiting `POST /capture`
    // client room for the actual capture and the SD write on top.
    TEST_ASSERT_LESS_THAN_UINT32(cfg::HTTP_CAPTURE_WAIT_TIMEOUT_MS / 2,
                                 cfg::CAMERA_WARMUP_BUDGET_MS);
}

// Two buffers are what let the sensor free-run and converge during boot rather
// than on the shutter path. At 1 the driver fills its only buffer at init and
// stops, so a grab returns a frame taken microseconds after power-on.
// cfg::CAMERA_FB_COUNT is a documented escape hatch, so allow 1 but require
// the constant and the macro to agree.
void testFrameBufferCount() {
    TEST_ASSERT_EQUAL_UINT32(CAMERA_FB_COUNT, static_cast<uint32_t>(cfg::CAMERA_FRAME_BUFFERS));
    TEST_ASSERT_GREATER_OR_EQUAL_UINT32(1, static_cast<uint32_t>(cfg::CAMERA_FRAME_BUFFERS));
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(3, static_cast<uint32_t>(cfg::CAMERA_FRAME_BUFFERS));
}

// The driver budgets the JPEG frame buffer at W*H/5 bytes. A saved frame must
// fit cfg::MAX_JPEG_SIZE, and OV2640 must NOT be at UXGA: that resolution is
// the one implicated in the bright-scene colour cast (esp32-camera#314).
void testPhotoFrameSizeWithinBudget() {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    const framesize_t fs = PHOTO_FRAMESIZE;
    TEST_ASSERT_LESS_THAN(FRAMESIZE_INVALID, fs);

    const size_t w = resolution[fs].width;
    const size_t h = resolution[fs].height;
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(static_cast<uint32_t>(cfg::MAX_JPEG_SIZE),
                                     static_cast<uint32_t>((w * h) / 5));

#if CAMERA_SENSOR == OV2640
    TEST_ASSERT_EQUAL(FRAMESIZE_SXGA, fs);
#endif
#endif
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
    RUN_TEST(testWarmupBudget);
    RUN_TEST(testFrameBufferCount);
    RUN_TEST(testPhotoFrameSizeWithinBudget);
    UNITY_END();
}

void loop() { delay(1000); }
