#include "CameraHandler.h"

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
namespace camera_real {
auto init() -> bool;
auto capture() -> camera::CaptureResult;
auto release() -> void;
auto profileName() -> const char*;
}
#else
namespace camera_mock {
auto init() -> bool;
auto capture() -> camera::CaptureResult;
auto release() -> void;
auto profileName() -> const char*;
}
#endif

namespace camera {

auto init() -> bool {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    return camera_real::init();
#else
    return camera_mock::init();
#endif
}

auto capture() -> CaptureResult {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    return camera_real::capture();
#else
    return camera_mock::capture();
#endif
}

auto release() -> void {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    camera_real::release();
#else
    camera_mock::release();
#endif
}

auto profileName() -> const char* {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    return camera_real::profileName();
#else
    return camera_mock::profileName();
#endif
}

}
