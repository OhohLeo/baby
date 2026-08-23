#include "CameraSettingsCodec.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "Config.h"

namespace {

// A token compare that treats nullptr as "no match" rather than crashing —
// every parser below is fed straight from wire data.
auto eq(const char* a, const char* b) -> bool {
    return a != nullptr && b != nullptr && std::strcmp(a, b) == 0;
}

}  // namespace

namespace cameraCodec {

auto lightFrequency(camera::LightFrequency f) -> const char* {
    switch (f) {
        case camera::LightFrequency::Hz50:
            return "hz50";
        case camera::LightFrequency::Hz60:
            return "hz60";
        case camera::LightFrequency::Auto:
            return "auto";
        default:
            return nullptr;
    }
}

auto lowLight(camera::LowLight l) -> const char* {
    switch (l) {
        case camera::LowLight::Off:
            return "off";
        case camera::LowLight::On:
            return "on";
        case camera::LowLight::Auto:
            return "auto";
        default:
            return nullptr;
    }
}

auto orientation(camera::Orientation o) -> const char* {
    switch (o) {
        case camera::Orientation::Normal:
            return "normal";
        case camera::Orientation::Flip:
            return "flip";
        case camera::Orientation::Mirror:
            return "mirror";
        case camera::Orientation::Rotate180:
            return "rotate180";
        default:
            return nullptr;
    }
}

auto sensorName() -> const char* { return camera::profileName(); }

auto parseLightFrequency(const char* token, camera::LightFrequency& out) -> bool {
    if (eq(token, "hz50")) {
        out = camera::LightFrequency::Hz50;
    } else if (eq(token, "hz60")) {
        out = camera::LightFrequency::Hz60;
    } else if (eq(token, "auto")) {
        out = camera::LightFrequency::Auto;
    } else {
        return false;
    }
    return true;
}

auto parseLowLight(const char* token, camera::LowLight& out) -> bool {
    if (eq(token, "off")) {
        out = camera::LowLight::Off;
    } else if (eq(token, "on")) {
        out = camera::LowLight::On;
    } else if (eq(token, "auto")) {
        out = camera::LowLight::Auto;
    } else {
        return false;
    }
    return true;
}

auto parseOrientation(const char* token, camera::Orientation& out) -> bool {
    if (eq(token, "normal")) {
        out = camera::Orientation::Normal;
    } else if (eq(token, "flip")) {
        out = camera::Orientation::Flip;
    } else if (eq(token, "mirror")) {
        out = camera::Orientation::Mirror;
    } else if (eq(token, "rotate180")) {
        out = camera::Orientation::Rotate180;
    } else {
        return false;
    }
    return true;
}

auto parseExposureBias(const char* token, int8_t& out) -> bool {
    if (token == nullptr || *token == '\0') {
        return false;
    }
    // strtol rather than atoi so trailing junk is caught: "1x" must be
    // rejected, not silently read as 1.
    char* end = nullptr;
    const long v = std::strtol(token, &end, 10);
    if (end == token || end == nullptr || *end != '\0') {
        return false;
    }
    if (v < cfg::CAMERA_EXPOSURE_BIAS_MIN || v > cfg::CAMERA_EXPOSURE_BIAS_MAX) {
        return false;
    }
    out = static_cast<int8_t>(v);
    return true;
}

auto applyKeyValue(camera::Settings& s, const char* key, const char* value) -> bool {
    if (eq(key, "light_frequency")) {
        return parseLightFrequency(value, s.lightFrequency);
    }
    if (eq(key, "exposure_bias")) {
        return parseExposureBias(value, s.exposureBias);
    }
    if (eq(key, "low_light")) {
        return parseLowLight(value, s.lowLight);
    }
    if (eq(key, "orientation")) {
        return parseOrientation(value, s.orientation);
    }
    return false;  // unknown key
}

auto formatCsv(const camera::Settings& s, char* buf, size_t len) -> size_t {
    if (buf == nullptr || len == 0) {
        return 0;
    }
    const char* freq = lightFrequency(s.lightFrequency);
    const char* low = lowLight(s.lowLight);
    const char* orient = orientation(s.orientation);
    if (freq == nullptr || low == nullptr || orient == nullptr) {
        buf[0] = '\0';
        return 0;
    }

    const int written = std::snprintf(
        buf, len,
        "light_frequency=%s,exposure_bias=%d,low_light=%s,orientation=%s,"
        "sensor=%s,resolution=%ux%u,jpeg_quality=%u",
        freq, static_cast<int>(s.exposureBias), low, orient, sensorName(),
        static_cast<unsigned>(camera::frameWidth()), static_cast<unsigned>(camera::frameHeight()),
        static_cast<unsigned>(camera::jpegQuality()));

    // snprintf truncates rather than overflowing, but a truncated csv would be
    // a malformed token on the wire — better to emit nothing than half a
    // payload the app would parse as a settings change.
    if (written < 0 || static_cast<size_t>(written) >= len) {
        buf[0] = '\0';
        return 0;
    }
    return static_cast<size_t>(written);
}

}  // namespace cameraCodec
