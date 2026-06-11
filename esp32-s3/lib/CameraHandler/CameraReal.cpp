#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION

#include "CameraHandler.h"
#include "Logger.h"
#include "esp_camera.h"

namespace {

constexpr int PWDN_GPIO_NUM = -1;
constexpr int RESET_GPIO_NUM = -1;
constexpr int XCLK_GPIO_NUM = 14;
constexpr int SIOD_GPIO_NUM = 17;
constexpr int SIOC_GPIO_NUM = 18;

constexpr int Y9_GPIO_NUM = 3;
constexpr int Y8_GPIO_NUM = 4;
constexpr int Y7_GPIO_NUM = 5;
constexpr int Y6_GPIO_NUM = 6;
constexpr int Y5_GPIO_NUM = 7;
constexpr int Y4_GPIO_NUM = 8;
constexpr int Y3_GPIO_NUM = 9;
constexpr int Y2_GPIO_NUM = 11;
constexpr int VSYNC_GPIO_NUM = 15;
constexpr int HREF_GPIO_NUM = 16;
constexpr int PCLK_GPIO_NUM = 13;

constexpr int XCLK_FREQ_HZ = 20000000;

camera_fb_t* current_fb = nullptr;

}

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
    config.frame_size = FRAMESIZE_VGA;
    config.jpeg_quality = 12;
    config.fb_count = 1;
    config.fb_location = CAMERA_FB_IN_PSRAM;

    esp_err_t err = esp_camera_init(&config);
    if (err != ESP_OK) {
        LOG_ERROR(TAG_CAM, "Camera init failed with error 0x%x", err);
        return false;
    }

    LOG_INFO(TAG_CAM, "Camera initialized successfully");
    return true;
}

auto capture() -> camera::CaptureResult {
    if (current_fb != nullptr) {
        LOG_WARNING(TAG_CAM, "Previous frame not released, releasing now");
        esp_camera_fb_return(current_fb);
        current_fb = nullptr;
    }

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
#else
    return "OV2640";
#endif
}

}

#endif
