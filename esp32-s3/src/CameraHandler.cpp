#include "CameraHandler.h"

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
namespace camera_real {
bool init();
camera::CaptureResult capture();
void release();
const char* profileName();
}
#else
namespace camera_mock {
bool init();
camera::CaptureResult capture();
void release();
const char* profileName();
}
#endif

namespace camera {

bool init() {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    return camera_real::init();
#else
    return camera_mock::init();
#endif
}

CaptureResult capture() {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    return camera_real::capture();
#else
    return camera_mock::capture();
#endif
}

void release() {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    camera_real::release();
#else
    camera_mock::release();
#endif
}

const char* profileName() {
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
    return camera_real::profileName();
#else
    return camera_mock::profileName();
#endif
}

}
