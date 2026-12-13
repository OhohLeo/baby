#pragma once

#include <cstddef>
#include <cstdint>

namespace camera {

struct CaptureResult {
    const uint8_t* data;
    size_t length;
    bool valid;
};

// Mains flicker rate, which is what produces horizontal banding under
// artificial light. The right value is a property of WHERE the device is, not
// of the sensor, so it is a setting rather than a per-sensor constant.
//
// esp32-camera exposes no API for this — see applyLightFrequency() — and the
// driver's own defaults disagree across sensors: OV2640 is left at its 60 Hz
// reset default because the driver never writes COM3 at all, while
// OV3660/OV5640 are hard-coded to manual 50 Hz. One of those is wrong wherever
// you are.
enum class LightFrequency : uint8_t {
    Hz50 = 0,  // Europe, most of Asia and Africa
    Hz60 = 1,  // North America, Japan
    Auto = 2,  // let the sensor detect it; less reliable than naming it
};

// Whether the camera may work harder in a dim room, accepting more grain for a
// brighter picture. Semantic rather than a register: on OV2640 this drives the
// gain ceiling, on OV3660/OV5640 the sensor's night mode. `Auto` decides from
// the metering the sensor already reports.
enum class LowLight : uint8_t {
    Off = 0,
    On = 1,
    Auto = 2,
};

// Picture orientation, to match how the device is physically mounted.
enum class Orientation : uint8_t {
    Normal = 0,
    Flip = 1,       // vertical
    Mirror = 2,     // horizontal
    Rotate180 = 3,  // both
};

// The four user-facing camera settings. Deliberately small and semantic — no
// raw sensor value is exposed, because the same esp32-camera setter means
// different things on different sensors (see applyBaseProfile in
// CameraReal.cpp). Persisted in NVS; survives deep sleep.
struct Settings {
    LightFrequency lightFrequency;
    int8_t exposureBias;  // -2..+2, 0 neutral; biases AE, never replaces it
    LowLight lowLight;
    Orientation orientation;
};

bool init();
// Call only after capture worker is drained; frees driver/frame buffers.
bool shutdown();
CaptureResult capture();
void release();
const char* profileName();

// Read-only facts about the fitted camera, for display.
uint16_t frameWidth();
uint16_t frameHeight();
uint8_t jpegQuality();

Settings settings();

// Validate, apply and persist. Returns false and changes NOTHING if any field
// is out of range — callers surface that as HTTP 400 / no BLE CAM: echo.
//
// A successful apply restarts the warm-up budget: ISP/AEC/AWB register writes
// only take effect on subsequent frames, so the next capture has to let the
// sensor act on them.
bool applySettings(const Settings& next);

}  // namespace camera
