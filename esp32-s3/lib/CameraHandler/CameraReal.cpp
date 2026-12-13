#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION

#include <Arduino.h>  // millis() — the warm-up budget is wall-clock
#include <Preferences.h>

#include "CameraHandler.h"
#include "Config.h"
#include "Logger.h"
#include "PocHardware.h"
#include "esp_camera.h"

namespace {

constexpr int PWDN_GPIO_NUM = -1;
constexpr int RESET_GPIO_NUM = -1;
#if defined(BOARD_WAVESHARE_POC)
// Waveshare ESP32-S3-CAM-OVxxxx official BSP. SCCB shares the already
// initialized external I2C bus on GPIO8/GPIO7 with the PCF85063A RTC.
constexpr int XCLK_GPIO_NUM = 38;
constexpr int SIOD_GPIO_NUM = -1;
constexpr int SIOC_GPIO_NUM = -1;
constexpr int Y9_GPIO_NUM = 21;
constexpr int Y8_GPIO_NUM = 39;
constexpr int Y7_GPIO_NUM = 40;
constexpr int Y6_GPIO_NUM = 42;
constexpr int Y5_GPIO_NUM = 46;
constexpr int Y4_GPIO_NUM = 48;
constexpr int Y3_GPIO_NUM = 47;
constexpr int Y2_GPIO_NUM = 45;
constexpr int VSYNC_GPIO_NUM = 17;
constexpr int HREF_GPIO_NUM = 18;
constexpr int PCLK_GPIO_NUM = 41;
#else
// Freenove ESP32-S3 WROOM CAM / ESP32-S3-EYE pinout.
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
#endif

// Sensor master clock. Overridable per build (-DCAMERA_XCLK_FREQ_HZ=...) so
// the bench can trade frame rate for less clock noise on the sensor.
#ifndef CAMERA_XCLK_FREQ_HZ
#define CAMERA_XCLK_FREQ_HZ 20000000
#endif
constexpr int XCLK_FREQ_HZ = CAMERA_XCLK_FREQ_HZ;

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

// OV5640 AEC max exposure, in lines, for the 60 Hz (0x3A02/03) and 50 Hz
// (0x3A14/15) banding paths. esp32-camera's table caps both at 0x03D8 = 984,
// about half the QXGA frame (VTS 0x07B0 = 1968), so in a dim room AE runs out
// of exposure early and reaches for gain — and at high gain this sensor's
// column noise shows as fine vertical stripes across the frame (bench,
// Waveshare POC: strong indoors, nearly gone in bright light). OmniVision's
// app note (QSXGA JPEG capture) sets the full VTS, with 6 x 50 Hz / 8 x 60 Hz
// max bands (0x3A0E / 0x3A0D). Written after esp_camera_init(), which is the
// only set_framesize call this firmware makes.
constexpr int OV5640_MAX_EXPOSURE_LINES = 0x07B0;
constexpr int OV5640_AEC_MAX_EXPO_60HZ_HI = 0x3A02;
constexpr int OV5640_AEC_MAX_EXPO_60HZ_LO = 0x3A03;
constexpr int OV5640_AEC_MAX_EXPO_50HZ_HI = 0x3A14;
constexpr int OV5640_AEC_MAX_EXPO_50HZ_LO = 0x3A15;
constexpr int OV5640_AEC_MAX_BANDS_60HZ = 0x3A0D;
constexpr int OV5640_AEC_MAX_BANDS_50HZ = 0x3A0E;

auto applyOv5640StillExposure(sensor_t* s) -> void {
    const int hi = (OV5640_MAX_EXPOSURE_LINES >> 8) & 0xFF;
    const int lo = OV5640_MAX_EXPOSURE_LINES & 0xFF;
    if (s->set_reg(s, OV5640_AEC_MAX_EXPO_60HZ_HI, 0xFF, hi) != 0 ||
        s->set_reg(s, OV5640_AEC_MAX_EXPO_60HZ_LO, 0xFF, lo) != 0 ||
        s->set_reg(s, OV5640_AEC_MAX_EXPO_50HZ_HI, 0xFF, hi) != 0 ||
        s->set_reg(s, OV5640_AEC_MAX_EXPO_50HZ_LO, 0xFF, lo) != 0 ||
        s->set_reg(s, OV5640_AEC_MAX_BANDS_60HZ, 0x3F, 0x08) != 0 ||
        s->set_reg(s, OV5640_AEC_MAX_BANDS_50HZ, 0x3F, 0x06) != 0) {
        LOG_WARNING(TAG_CAM, "[CAM] OV5640 max-exposure write failed");
    }
}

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

camera::Settings current_settings = {
    static_cast<camera::LightFrequency>(CAMERA_LIGHT_FREQ_DEFAULT),
    0,
    camera::LowLight::Auto,
    camera::Orientation::Normal,
};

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
            // Not on OV5640: there set_brightness(+1) is a flat +16 offset in
            // the digital effects block (0x5587), which lifts the blacks into
            // a milky, low-contrast haze (bench, Waveshare POC).
            s->set_brightness(s, s->id.PID == OV5640_PID ? 0 : OV_FAMILY_BRIGHTNESS);
            s->set_saturation(s, OV_FAMILY_SATURATION);
            if (s->id.PID == OV3660_PID) {
                // Mounting orientation, not a sensor property — kept exactly as
                // it was for OV3660 so this commit changes no image geometry.
                // Becomes the default for the runtime `orientation` setting.
                // Left alone for OV5640: that env is new and unverified, so
                // guessing a flip would be worse than not flipping.
                s->set_vflip(s, 1);
            } else {
                applyOv5640StillExposure(s);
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

// Apply the exposure nudge. Biases the sensor's own auto-exposure toward a
// brighter or darker target; it does NOT switch AE off. (Manual exposure would
// mean set_exposure_ctrl(0) + set_aec_value, i.e. reimplementing auto-exposure
// by hand and doing it worse than the sensor in almost every scene — which is
// why no such knob exists.)
//
// Native ranges differ: +/-2 on OV2640, +/-5 on OV3660/OV5640. The wire range
// is the narrower one, scaled up for the family that can do more.
auto applyExposureBias(sensor_t* s, int8_t bias) -> void {
    if (s == nullptr || s->set_ae_level == nullptr) {
        return;
    }
    const int scaled = (s->id.PID == OV2640_PID) ? bias : bias * 2;
    s->set_ae_level(s, scaled);
}

// Apply the low-light preference.
//
// The clearest example of why these settings are semantic. `set_aec2` is an
// AEC-algorithm select on OV2640 and NIGHT MODE on OV3660/OV5640 — the driver
// source comment on the latter literally reads "night mode enable". A UI
// slider wired straight to aec2 would be lying to the user on one of the two
// families, so the mapping lives here.
auto applyLowLight(sensor_t* s, bool enable) -> void {
#if defined(BOARD_WAVESHARE_POC)
    pocHardware::BusGuard bus;
    if (!bus.held()) return;
#endif
    if (s == nullptr) {
        return;
    }
    switch (s->id.PID) {
        case OV2640_PID:
            // More headroom for the AGC in a dim room, at the cost of noise.
            // Correct enum semantics on this sensor (COM9[7:5]).
            if (s->set_gainceiling != nullptr) {
                s->set_gainceiling(s, enable ? OV2640_GAIN_CEILING : GAINCEILING_8X);
            }
            if (s->set_aec2 != nullptr) {
                // The DSP AEC can counteract ae_level on this sensor; turning
                // it off is what makes the exposure nudge visible in dim light.
                s->set_aec2(s, enable ? 0 : 1);
            }
            break;

        case OV3660_PID:
        case OV5640_PID:
            if (s->set_aec2 != nullptr) {
                s->set_aec2(s, enable ? 1 : 0);  // night mode on THIS family
            }
            // Never set_gainceiling here — raw fixed point, not the enum.
            break;

        default:
            break;
    }
}

auto applyOrientation(sensor_t* s, camera::Orientation o) -> void {
    if (s == nullptr || s->set_vflip == nullptr || s->set_hmirror == nullptr) {
        return;
    }
    const bool flip = (o == camera::Orientation::Flip || o == camera::Orientation::Rotate180);
    const bool mirror = (o == camera::Orientation::Mirror || o == camera::Orientation::Rotate180);
    s->set_vflip(s, flip ? 1 : 0);
    s->set_hmirror(s, mirror ? 1 : 0);
}

// --- Scene metering readback -------------------------------------------------
//
// The sensor has already done the metering; this reads it back rather than
// re-deriving it. That is the whole reason there is no scene classifier here: a
// tiny CNN would cost ~300 KB of flash plus a tensor arena plus a training set
// of this sensor's own frames, to infer a light level the AEC has already
// measured and published in two registers.
//
// Used for convergence detection: `exposure * gain` is a monotone proxy for
// scene light, so when it stops moving between frames the 3A loops have
// settled and there is nothing left to wait for.

// OV2640, bank-1 addresses (see the COM3 note above for the bit-8 encoding).
constexpr int OV2640_GAIN = 0x100;
constexpr int OV2640_REG04 = 0x104;
constexpr int OV2640_AEC = 0x110;
constexpr int OV2640_REG45 = 0x145;

// OV3660 / OV5640 exposure (20-bit, 1/16 line) and gain (10-bit, 6.4 fixed).
constexpr int OV_FAMILY_AEC_HI = 0x3500;
constexpr int OV_FAMILY_AEC_MID = 0x3501;
constexpr int OV_FAMILY_AEC_LO = 0x3502;
constexpr int OV_FAMILY_GAIN_HI = 0x350A;
constexpr int OV_FAMILY_GAIN_LO = 0x350B;

// Frames that must be drained before an early exit is believed, so a pair of
// identical reads taken before the sensor has produced anything new cannot be
// mistaken for convergence.
constexpr uint32_t WARMUP_MIN_FRAMES = 3;

// Relative tolerance for "stopped moving", as a reciprocal: 16 => ~6%.
constexpr uint32_t WARMUP_SETTLE_RECIP = 16;

struct SceneStats {
    uint32_t light;  // exposure * gain; 0 when unknown
    bool valid;
};

auto readSceneStats(sensor_t* s) -> SceneStats {
#if defined(BOARD_WAVESHARE_POC)
    pocHardware::BusGuard bus;
    if (!bus.held()) return {};
#endif
    if (s == nullptr || s->get_reg == nullptr) {
        return {0, false};
    }
    int a = -1;
    int b = -1;
    int c = -1;
    int d = -1;
    uint32_t exposure = 0;
    uint32_t gain = 0;

    switch (s->id.PID) {
        case OV2640_PID:
            a = s->get_reg(s, OV2640_REG45, 0x3F);
            b = s->get_reg(s, OV2640_AEC, 0xFF);
            c = s->get_reg(s, OV2640_REG04, 0x03);
            d = s->get_reg(s, OV2640_GAIN, 0xFF);
            if (a < 0 || b < 0 || c < 0 || d < 0) {
                return {0, false};
            }
            exposure = (static_cast<uint32_t>(a) << 10) | (static_cast<uint32_t>(b) << 2) |
                       static_cast<uint32_t>(c);
            gain = static_cast<uint32_t>(d);
            break;

        case OV3660_PID:
        case OV5640_PID:
            a = s->get_reg(s, OV_FAMILY_AEC_HI, 0x0F);
            b = s->get_reg(s, OV_FAMILY_AEC_MID, 0xFF);
            c = s->get_reg(s, OV_FAMILY_AEC_LO, 0xFF);
            if (a < 0 || b < 0 || c < 0) {
                return {0, false};
            }
            exposure = (static_cast<uint32_t>(a) << 16) | (static_cast<uint32_t>(b) << 8) |
                       static_cast<uint32_t>(c);
            a = s->get_reg(s, OV_FAMILY_GAIN_HI, 0x03);
            b = s->get_reg(s, OV_FAMILY_GAIN_LO, 0xFF);
            if (a < 0 || b < 0) {
                return {0, false};
            }
            gain = (static_cast<uint32_t>(a) << 8) | static_cast<uint32_t>(b);
            break;

        default:
            return {0, false};
    }

    // Bounded by construction: exposure < 2^20 and gain < 2^10 on the OV
    // family, so the product cannot overflow 32 bits.
    return {exposure * gain, true};
}

// True when two consecutive readings agree closely enough to call the metering
// settled. A failed I2C read is never treated as agreement — an unknown reading
// falls back to spending the full budget, which is the safe direction.
auto settled(SceneStats a, SceneStats b) -> bool {
    if (!a.valid || !b.valid) {
        return false;
    }
    const uint32_t hi = a.light > b.light ? a.light : b.light;
    const uint32_t lo = a.light > b.light ? b.light : a.light;
    if (hi == 0) {
        return false;  // no light reading yet; not the same as "converged dark"
    }
    return (hi - lo) * WARMUP_SETTLE_RECIP <= hi;
}

// Light level above which `LowLight::Auto` turns low-light on. `light` is
// exposure * gain read back from the sensor, so it RISES as the scene darkens.
//
// NEEDS BENCH CALIBRATION. Reference point: a normally-lit indoor room on a
// real OV3660 measured light=1455104. This threshold is ~5.5x that, i.e.
// "meaningfully dimmer than a lit room". Every warm-up logs its light value
// (`[CAM] warmup ... (light=N)`), so calibrating is a matter of reading the log
// in the rooms the device actually lives in rather than guessing again.
constexpr uint32_t LOW_LIGHT_AUTO_THRESHOLD = 8000000;

// Whether the low-light registers are currently applied, so `Auto` only writes
// on a genuine transition rather than every capture.
bool low_light_applied = false;

// Range check. Runs on every write from the wire AND on every read back from
// NVS, so a stored blob that predates a narrowed range cannot resurrect an
// out-of-range value.
auto validate(const camera::Settings& c) -> bool {
    switch (c.lightFrequency) {
        case camera::LightFrequency::Hz50:
        case camera::LightFrequency::Hz60:
        case camera::LightFrequency::Auto:
            break;
        default:
            return false;
    }
    switch (c.lowLight) {
        case camera::LowLight::Off:
        case camera::LowLight::On:
        case camera::LowLight::Auto:
            break;
        default:
            return false;
    }
    switch (c.orientation) {
        case camera::Orientation::Normal:
        case camera::Orientation::Flip:
        case camera::Orientation::Mirror:
        case camera::Orientation::Rotate180:
            break;
        default:
            return false;
    }
    return c.exposureBias >= cfg::CAMERA_EXPOSURE_BIAS_MIN &&
           c.exposureBias <= cfg::CAMERA_EXPOSURE_BIAS_MAX;
}

auto applyAllSettings(sensor_t* s, const camera::Settings& cfg) -> void {
    applyLightFrequency(s, cfg.lightFrequency);
    applyExposureBias(s, cfg.exposureBias);
    applyOrientation(s, cfg.orientation);
    if (cfg.lowLight != camera::LowLight::Auto) {
        low_light_applied = (cfg.lowLight == camera::LowLight::On);
        applyLowLight(s, low_light_applied);
    }
    // Auto is resolved during warm-up, once the metering has actually
    // converged — deciding here would read an unsettled sensor.
}

auto loadSettings() -> void {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_CAMERA_NAMESPACE, /*readOnly=*/true)) {
        // No namespace yet: first boot, or a device that has never been
        // configured. The compiled defaults already improve on the driver's,
        // so this is not an error.
        LOG_INFO(TAG_CAM, "[CAM] no stored settings — using defaults");
        return;
    }
    current_settings.lightFrequency = static_cast<camera::LightFrequency>(prefs.getUChar(
        cfg::NVS_CAMERA_KEY_LIGHTFREQ, static_cast<uint8_t>(current_settings.lightFrequency)));
    current_settings.exposureBias = static_cast<int8_t>(
        prefs.getChar(cfg::NVS_CAMERA_KEY_EXPBIAS, current_settings.exposureBias));
    current_settings.lowLight = static_cast<camera::LowLight>(prefs.getUChar(
        cfg::NVS_CAMERA_KEY_LOWLIGHT, static_cast<uint8_t>(current_settings.lowLight)));
    current_settings.orientation = static_cast<camera::Orientation>(prefs.getUChar(
        cfg::NVS_CAMERA_KEY_ORIENT, static_cast<uint8_t>(current_settings.orientation)));
    prefs.end();

    // Stored values are validated on the way back in as well as on the way out:
    // an NVS blob can survive a firmware change that narrowed a range.
    if (!validate(current_settings)) {
        LOG_WARNING(TAG_CAM, "[CAM] stored settings out of range — reverting to defaults");
        current_settings = {static_cast<camera::LightFrequency>(CAMERA_LIGHT_FREQ_DEFAULT), 0,
                            camera::LowLight::Auto, camera::Orientation::Normal};
    }
}

auto saveSettings(const camera::Settings& next) -> bool {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_CAMERA_NAMESPACE, /*readOnly=*/false)) {
        LOG_ERROR(TAG_CAM, "[CAM] cannot open NVS to persist settings");
        return false;
    }
    prefs.putUChar(cfg::NVS_CAMERA_KEY_LIGHTFREQ, static_cast<uint8_t>(next.lightFrequency));
    prefs.putChar(cfg::NVS_CAMERA_KEY_EXPBIAS, next.exposureBias);
    prefs.putUChar(cfg::NVS_CAMERA_KEY_LOWLIGHT, static_cast<uint8_t>(next.lowLight));
    prefs.putUChar(cfg::NVS_CAMERA_KEY_ORIENT, static_cast<uint8_t>(next.orientation));
    prefs.end();
    return true;
}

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
    sensor_t* s = esp_camera_sensor_get();
    const uint32_t started = millis();
    uint32_t drained = 0;
    bool converged = false;
    SceneStats prev = readSceneStats(s);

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

        // Polled BETWEEN grabs, deliberately: the sensor's AEC only advances
        // while frames are streaming, so a tight read loop would see a frozen
        // value and conclude it had converged when nothing had happened yet.
        const SceneStats cur = readSceneStats(s);
        if (drained >= WARMUP_MIN_FRAMES && settled(prev, cur)) {
            converged = true;
            break;
        }
        prev = cur;
    }

    LOG_INFO(TAG_CAM, "[CAM] warmup %s after %lu frames in %lu ms (light=%lu)",
             converged ? "converged" : "budget spent", static_cast<unsigned long>(drained),
             static_cast<unsigned long>(millis() - started),
             static_cast<unsigned long>(prev.valid ? prev.light : 0));

    // Resolve LowLight::Auto here and nowhere else: this is the one moment the
    // metering is both converged and about to be used. `light` rises as the
    // scene darkens.
    //
    // Only written on a genuine transition, so a steady room does not rewrite
    // registers before every capture. When it does flip, the change lands for
    // the NEXT capture rather than this one — re-draining here would spend a
    // budget that has usually already gone, and a one-capture lag on an
    // automatic convenience is a better trade than a slower shutter.
    if (current_settings.lowLight == camera::LowLight::Auto && prev.valid) {
        const bool want = prev.light >= LOW_LIGHT_AUTO_THRESHOLD;
        if (want != low_light_applied) {
            applyLowLight(s, want);
            low_light_applied = want;
            LOG_INFO(TAG_CAM, "[CAM] auto low-light %s (light=%lu)", want ? "on" : "off",
                     static_cast<unsigned long>(prev.light));
        }
    }
}

}  // namespace

namespace camera_real {
static bool s_initialized = false;

auto init() -> bool {
#if defined(BOARD_WAVESHARE_POC)
    pocHardware::BusGuard bus;
    if (!bus.held() || !pocHardware::setCameraPower(true)) return false;
#endif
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
#if defined(BOARD_WAVESHARE_POC)
    config.sccb_i2c_port = 0;
#endif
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
    // Stored settings override the compiled defaults; applyAllSettings covers
    // the light frequency, so it is not applied separately here.
    loadSettings();
    applyAllSettings(sensor, current_settings);

    // Start the clock NOW, not at the shutter. Everything setup() does after
    // this point — bootConfig, USB MSC, the Core-1 task, the BLE stack,
    // advertising — is time the sensor spends converging for free.
    armWarmup();
    LOG_INFO(TAG_CAM, "[CAM] warmup armed (%lu ms budget)",
             static_cast<unsigned long>(cfg::CAMERA_WARMUP_BUDGET_MS));

    s_initialized = true;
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

auto shutdown() -> bool {
#if defined(BOARD_WAVESHARE_POC)
    pocHardware::BusGuard bus;
    if (!bus.held()) return false;
#endif
    if (!s_initialized) return true;
    release();
    const esp_err_t result = esp_camera_deinit();
    if (result != ESP_OK) return false;
    s_initialized = false;
    return true;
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

auto frameWidth() -> uint16_t { return resolution[PHOTO_FRAMESIZE].width; }

auto frameHeight() -> uint16_t { return resolution[PHOTO_FRAMESIZE].height; }

auto jpegQuality() -> uint8_t { return PHOTO_JPEG_QUALITY; }

auto settings() -> camera::Settings { return current_settings; }

auto applySettings(const camera::Settings& next) -> bool {
#if defined(BOARD_WAVESHARE_POC)
    pocHardware::BusGuard bus;
    if (!bus.held()) return false;
#endif
    if (!validate(next)) {
        LOG_WARNING(TAG_CAM, "[CAM] settings rejected — out of range");
        return false;  // nothing applied, nothing persisted
    }
    sensor_t* s = esp_camera_sensor_get();
    if (s == nullptr) {
        LOG_ERROR(TAG_CAM, "[CAM] no sensor handle — settings not applied");
        return false;
    }
    current_settings = next;
    applyAllSettings(s, current_settings);
    if (!saveSettings(current_settings)) {
        // Applied but not persisted. Reported as success because the user's
        // change IS in force; it just will not survive a power cycle. Logged
        // loudly rather than failing a request that visibly worked.
        LOG_WARNING(TAG_CAM, "[CAM] settings applied but NOT persisted");
    }

    // ISP/AEC/AWB writes only take effect on subsequent frames, so the next
    // capture has to let the sensor act on them.
    armWarmup();
    LOG_INFO(TAG_CAM, "[CAM] settings applied — warmup re-armed");
    return true;
}

}  // namespace camera_real

#endif
