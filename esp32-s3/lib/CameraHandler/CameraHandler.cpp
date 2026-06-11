#include "CameraHandler.h"

// Select the backend implementation at compile time, then alias it as `impl` so
// the public dispatch below stays free of repeated #if ladders.
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
namespace camera_real {
auto init() -> bool;
auto capture() -> camera::CaptureResult;
auto release() -> void;
auto profileName() -> const char*;
}
namespace impl = camera_real;
#else
namespace camera_mock {
auto init() -> bool;
auto capture() -> camera::CaptureResult;
auto release() -> void;
auto profileName() -> const char*;
}
namespace impl = camera_mock;
#endif

namespace camera {

auto init() -> bool { return impl::init(); }

auto capture() -> CaptureResult { return impl::capture(); }

auto release() -> void { impl::release(); }

auto profileName() -> const char* { return impl::profileName(); }

}
