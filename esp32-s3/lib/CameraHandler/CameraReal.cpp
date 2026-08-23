#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION

#include <Arduino.h>  // millis() — the warm-up budget is wall-clock

#include "CameraHandler.h"
#include "Config.h"
#include "Logger.h"
#include "esp_camera.h"

namespace {

// Freenove ESP32-S3 WROOM CAM / ESP32-S3-EYE pinout. Must match the board's
// fixed wiring; see examples/Freenove_.../Sketch_32.1_CameraWebServer/camera_pins.h
// (CAMERA_MODEL_ESP32S3_EYE). The SD card lives on a separate SD_MMC bus
// (GPIO 38/39/40) and the shutter button on GPIO 0, so none of these collide.
constexpr int PWDN_GPIO_NUM = -1;
constexpr int RESET_GPIO_NUM = -1;
constexpr int XCLK_GPIO_NUM = 15;
constexpr int SIOD_GPIO_NUM = 4;
constexpr int SIOC_GPIO_NUM = 5;

constexpr int Y9_GPIO_NUM = 16;
constexpr int Y8_GPIO_NUM = 17;
constexpr int Y7_GPIO_NUM = 18;
constexpr int Y6_GPIO_NUM = 12;
constexpr int Y5_GPIO_NUM = 10;
constexpr int Y4_GPIO_NUM = 8;
constexpr int Y3_GPIO_NUM = 9;
constexpr int Y2_GPIO_NUM = 11;
constexpr int VSYNC_GPIO_NUM = 6;
constexpr int HREF_GPIO_NUM = 7;
constexpr int PCLK_GPIO_NUM = 13;

constexpr int XCLK_FREQ_HZ = 20000000;

// Capture resolution. Override per environment with
// -DPHOTO_FRAMESIZE=FRAMESIZE_xxx (see framesize_t in esp_camera). Default QXGA
// (2048x1536), the OV3660's maximum. NOTE: a sensor can't exceed its own max
// (e.g. OV2640 tops out at UXGA), so the realhw envs set this explicitly.
#ifndef PHOTO_FRAMESIZE
#define PHOTO_FRAMESIZE FRAMESIZE_QXGA
#endif

// JPEG quality, 0-63; lower = better quality but larger files.
#ifndef PHOTO_JPEG_QUALITY
#define PHOTO_JPEG_QUALITY 10
#endif

camera_fb_t* current_fb = nullptr;

// Deadline after which the sensor's 3A loops are assumed converged. Armed by
// init() and re-armed by any settings change, because ISP/AEC/AWB register
// writes only take effect on SUBSEQUENT frames, not immediately.
uint32_t warm_until_ms = 0;

auto armWarmup() -> void { warm_until_ms = millis() + cfg::CAMERA_WARMUP_BUDGET_MS; }

// Signed difference so the millis() rollover at ~49.7 days cannot wedge the
// drain loop into waiting another full period.
auto warmupPending() -> bool { return static_cast<int32_t>(warm_until_ms - millis()) > 0; }

// Spend whatever is left of the warm-up budget before the keeper frame.
//
// Normally a no-op: init() runs early in setup() and the budget has already
// elapsed by the time a shutter press reaches Core 1. When it does drain, each
// get/return cycle costs one frame period — returning the buffer is what lets
// the driver capture a fresh frame, which is also why this cannot be replaced
// by a plain delay() at fb_count 1.
//
// Runs on the Core-1 photo_capture task, which is not subscribed to the task
// WDT; the Core-0 waiter feeds the WDT with its own chunked take.
auto warmUp() -> void {
    if (!warmupPending()) {
        return;
    }
    const uint32_t started = millis();
    uint32_t drained = 0;
    while (warmupPending()) {
        camera_fb_t* fb = esp_camera_fb_get();
        if (fb == nullptr) {
            // Never spin on a failing sensor: the capture below will report the
            // real error. Leaving the deadline armed would re-enter this loop
            // on every subsequent attempt.
            LOG_WARNING(TAG_CAM, "[CAM] warmup aborted — frame grab failed");
            warm_until_ms = millis();
            break;
        }
        esp_camera_fb_return(fb);
        drained++;
    }
    LOG_INFO(TAG_CAM, "[CAM] warmup drained %lu frames in %lu ms",
             static_cast<unsigned long>(drained), static_cast<unsigned long>(millis() - started));
}

}  // namespace

namespace camera_real {

auto init() -> bool {
    camera_config_t config = {};  // zero-init so unset fields (grab_mode, etc.) are defined
    config.ledc_channel = LEDC_CHANNEL_0;
    config.ledc_timer = LEDC_TIMER_0;
    config.pin_d0 = Y2_GPIO_NUM;
    config.pin_d1 = Y3_GPIO_NUM;
    config.pin_d2 = Y4_GPIO_NUM;
    config.pin_d3 = Y5_GPIO_NUM;
    config.pin_d4 = Y6_GPIO_NUM;
    config.pin_d5 = Y7_GPIO_NUM;
    config.pin_d6 = Y8_GPIO_NUM;
    config.pin_d7 = Y9_GPIO_NUM;
    config.pin_xclk = XCLK_GPIO_NUM;
    config.pin_pclk = PCLK_GPIO_NUM;
    config.pin_vsync = VSYNC_GPIO_NUM;
    config.pin_href = HREF_GPIO_NUM;
    config.pin_sccb_sda = SIOD_GPIO_NUM;
    config.pin_sccb_scl = SIOC_GPIO_NUM;
    config.pin_pwdn = PWDN_GPIO_NUM;
    config.pin_reset = RESET_GPIO_NUM;
    config.xclk_freq_hz = XCLK_FREQ_HZ;
    config.pixel_format = PIXFORMAT_JPEG;
    config.frame_size = PHOTO_FRAMESIZE;
    config.jpeg_quality = PHOTO_JPEG_QUALITY;
    config.fb_count = cfg::CAMERA_FRAME_BUFFERS;
    config.fb_location = CAMERA_FB_IN_PSRAM;
    // Set EXPLICITLY. The `= {}` zero-init above yields CAMERA_GRAB_WHEN_EMPTY,
    // which with more than one buffer would leave stale frames queued; LATEST
    // keeps the queue at fb_count-1 so a completed frame evicts the oldest.
    // Documented as a no-op at fb_count 1 (cfg::CAMERA_FRAME_BUFFERS escape
    // hatch), which is why the warm-up drain below does not depend on it.
    config.grab_mode = CAMERA_GRAB_LATEST;

    esp_err_t err = esp_camera_init(&config);
    if (err != ESP_OK) {
        LOG_ERROR(TAG_CAM, "Camera init failed with error 0x%x", err);
        return false;
    }

    sensor_t* s = esp_camera_sensor_get();
#if CAMERA_SENSOR == OV3660
    if (s->id.PID == OV3660_PID) {
        s->set_vflip(s, 1);
        s->set_brightness(s, 1);
        s->set_saturation(s, -2);
    }
#endif

    // Start the clock NOW, not at the shutter. Everything setup() does after
    // this point — bootConfig, USB MSC, the Core-1 task, the BLE stack,
    // advertising — is time the sensor spends converging for free.
    armWarmup();
    LOG_INFO(TAG_CAM, "[CAM] warmup armed (%lu ms budget)",
             static_cast<unsigned long>(cfg::CAMERA_WARMUP_BUDGET_MS));

    LOG_INFO(TAG_CAM, "Camera initialized successfully");
    return true;
}

auto capture() -> camera::CaptureResult {
    if (current_fb != nullptr) {
        LOG_WARNING(TAG_CAM, "Previous frame not released, releasing now");
        esp_camera_fb_return(current_fb);
        current_fb = nullptr;
    }

    // Ordering matters: AFTER the defensive release above (so the drain has a
    // buffer to cycle) and BEFORE the keeper grab. Normally returns instantly —
    // see cfg::CAMERA_WARMUP_BUDGET_MS.
    warmUp();

    current_fb = esp_camera_fb_get();
    if (current_fb == nullptr) {
        LOG_ERROR(TAG_CAM, "Camera capture failed");
        return {nullptr, 0, false};
    }

    LOG_INFO(TAG_CAM, "Photo captured successfully! Size: %zu bytes", current_fb->len);
    return {current_fb->buf, current_fb->len, true};
}

auto release() -> void {
    if (current_fb != nullptr) {
        esp_camera_fb_return(current_fb);
        current_fb = nullptr;
    }
}

auto profileName() -> const char* {
#if CAMERA_SENSOR == OV5640
    return "OV5640";
#elif CAMERA_SENSOR == OV3660
    return "OV3660";
#else
    return "OV2640";
#endif
}

}  // namespace camera_real

#endif
