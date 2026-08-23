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

bool init();
CaptureResult capture();
void release();
const char* profileName();

}
