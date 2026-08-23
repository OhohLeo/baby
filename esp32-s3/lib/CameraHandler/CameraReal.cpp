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

// Vendor tweak carried over from CameraWebServer.ino. This family
// oversaturates; the native saturation range here is -4..+4, so -2 is a
// half-step rather than a rail.
constexpr int OV_FAMILY_BRIGHTNESS = 1;
constexpr int OV_FAMILY_SATURATION = -2;

// Undoes the 2x cap esp_camera_init() forces on OV2640 (see applyBaseProfile).
// Higher ceiling = brighter dim rooms, at the cost of more noise. This is the
// one genuine judgement call in the profile; bench it, and note that the
// runtime `low_light` setting will drive exactly this knob.
#ifndef OV2640_GAIN_CEILING
#define OV2640_GAIN_CEILING GAINCEILING_16X
#endif

// Default mains frequency, overridable per build. 50 Hz covers Europe, most of
// Asia and Africa; set -DCAMERA_LIGHT_FREQ_DEFAULT=1 for 60 Hz (North America,
// Japan) or =2 for sensor auto-detect. Becomes the NVS default for the runtime
// `light_frequency` setting.
#ifndef CAMERA_LIGHT_FREQ_DEFAULT
#define CAMERA_LIGHT_FREQ_DEFAULT 0
#endif

// --- OV2640 COM3, bank-1 register 0x0C ---
//
// The bank lives in bit 8 of the address for get_reg/set_reg
// (read_reg(sensor, (reg >> 8) & 0x01, reg & 0xFF), BANK_DSP=0 BANK_SENSOR=1),
// so sensor-bank 0x0C is addressed as 0x10C. Do NOT write BANK_SEL (0xFF)
// directly: ov2640.c caches the current bank in a file-static, and a raw write
// desyncs that cache so subsequent driver writes land in the wrong bank.
constexpr int OV2640_COM3 = 0x10C;
constexpr int OV2640_COM3_BAND_MASK = 0x06;
constexpr int OV2640_COM3_BAND_60HZ = 0x00;
constexpr int OV2640_COM3_BAND_AUTO = 0x02;
constexpr int OV2640_COM3_BAND_50HZ = 0x04;

// --- OV3660 / OV5640 ---
// 0x3C01 bit7: 1 = manual band selection, 0 = auto-detect.
// 0x3C00 bit2: 1 = 50 Hz, 0 = 60 Hz (only consulted in manual mode).
constexpr int OV_FAMILY_HZ_CTRL01 = 0x3C01;
constexpr int OV_FAMILY_HZ_CTRL01_MANUAL = 0x80;
constexpr int OV_FAMILY_HZ_CTRL00 = 0x3C00;
constexpr int OV_FAMILY_HZ_CTRL00_50HZ = 0x04;

auto lightFrequencyName(camera::LightFrequency f) -> const char* {
    switch (f) {
        case camera::LightFrequency::Hz60:
            return "60Hz";
        case camera::LightFrequency::Auto:
            return "auto";
        case camera::LightFrequency::Hz50:
        default:
            return "50Hz";
    }
}

// Select the mains-flicker band filter.
//
// This is the one image-quality control esp32-camera has no setter for. The
// upstream request has been open with no maintainer reply since 2021
// (esp32-camera#233), so the generic register API is the only route.
//
// Both sensor families already RUN a banding filter with both periods
// programmed; only the selector is wrong. On OV2640 the driver never writes
// COM3 at all — the COM3_BAND_* constants in ov2640_regs.h are dead code — so
// the chip sits at its 60 Hz reset default. On OV3660/OV5640 the settings table
// hard-codes manual 50 Hz. Under artificial light, getting this wrong is
// visible on every single photo.
auto applyLightFrequency(sensor_t* s, camera::LightFrequency freq) -> void {
    if (s == nullptr || s->set_reg == nullptr) {
        return;
    }
    switch (s->id.PID) {
        case OV2640_PID: {
            int band = OV2640_COM3_BAND_50HZ;
            if (freq == camera::LightFrequency::Hz60) {
                band = OV2640_COM3_BAND_60HZ;
            } else if (freq == camera::LightFrequency::Auto) {
                band = OV2640_COM3_BAND_AUTO;
            }
            s->set_reg(s, OV2640_COM3, OV2640_COM3_BAND_MASK, band);
            break;
        }

        case OV3660_PID:
        case OV5640_PID:
            if (freq == camera::LightFrequency::Auto) {
                // Clearing the manual bit hands the decision to the sensor. The
                // OV5640 datasheet says the auto-detect tuning registers want
                // vendor support, so this is the least reliable of the three.
                s->set_reg(s, OV_FAMILY_HZ_CTRL01, OV_FAMILY_HZ_CTRL01_MANUAL, 0x00);
                break;
            }
            s->set_reg(s, OV_FAMILY_HZ_CTRL01, OV_FAMILY_HZ_CTRL01_MANUAL,
                       OV_FAMILY_HZ_CTRL01_MANUAL);
            s->set_reg(s, OV_FAMILY_HZ_CTRL00, OV_FAMILY_HZ_CTRL00_50HZ,
                       freq == camera::LightFrequency::Hz50 ? OV_FAMILY_HZ_CTRL00_50HZ : 0x00);
            break;

        default:
            return;  // unknown silicon: leave the driver's defaults alone
    }
    LOG_INFO(TAG_CAM, "[CAM] light frequency %s", lightFrequencyName(freq));
}

// Corrections to esp32-camera's own defaults. Every line here fixes something
// the driver gets wrong for this hardware; none of it is a taste choice, and
// none of it is exposed on the wire.
//
// Dispatched on the RUNTIME sensor id rather than the CAMERA_SENSOR build flag,
// so a module that is not the one the firmware was built for still gets the
// corrections that match the silicon actually fitted.
auto applyBaseProfile(sensor_t* s) -> void {
    if (s == nullptr) {
        LOG_WARNING(TAG_CAM, "No sensor handle — base profile skipped");
        return;
    }
    switch (s->id.PID) {
        case OV2640_PID:
            // esp_camera_init() runs set_gainceiling(GAINCEILING_2X) for every
            // OV2640, overriding the 8x this sensor's own init table sets. That
            // cap is a leading cause of dark indoor photos. The enum semantics
            // are correct HERE (COM9[7:5]) — unlike the OV3660/OV5640 branch.
            s->set_gainceiling(s, OV2640_GAIN_CEILING);
            // The same block explicitly disables bad-pixel correction. wpc and
            // lenc are already enabled by it; only bpc needs undoing.
            s->set_bpc(s, 1);
            // Deliberately NOT touched: wpc / lenc / raw_gma / dcw and the AWB,
            // AEC and AGC loops are already correct at init. set_sharpness and
            // set_denoise are hard `return -1` stubs on this sensor.
            break;

        case OV3660_PID:
        case OV5640_PID:
            // ov3660.c and ov5640.c ship byte-identical setter implementations,
            // so these two share a branch.
            s->set_brightness(s, OV_FAMILY_BRIGHTNESS);
            s->set_saturation(s, OV_FAMILY_SATURATION);
            if (s->id.PID == OV3660_PID) {
                // Mounting orientation, not a sensor property — kept exactly as
                // it was for OV3660 so this commit changes no image geometry.
                // Becomes the default for the runtime `orientation` setting.
                // Left alone for OV5640: that env is new and unverified, so
                // guessing a flip would be worse than not flipping.
                s->set_vflip(s, 1);
            }
            // NEVER call set_gainceiling on this family. The setter writes its
            // RAW argument as a 6.4 fixed-point gain into 0x3A18/0x3A19, not the
            // enum: GAINCEILING_16X (enum value 3) would write 3, i.e. a 0.19x
            // ceiling — "you may not apply gain". The init-table default is
            // 0x00F8 = 15.5x and is what we want. Same trap for set_sharpness /
            // set_denoise, which work here but disable auto-sharpen and amplify
            // sensor noise.
            break;

        default:
            LOG_WARNING(TAG_CAM, "Unknown sensor PID 0x%04x — driver defaults kept",
                        static_cast<unsigned>(s->id.PID));
            break;
    }
}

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

    sensor_t* sensor = esp_camera_sensor_get();
    applyBaseProfile(sensor);
    applyLightFrequency(sensor, static_cast<camera::LightFrequency>(CAMERA_LIGHT_FREQ_DEFAULT));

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
