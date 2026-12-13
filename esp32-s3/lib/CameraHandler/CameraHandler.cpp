#include "CameraHandler.h"

// Select the backend implementation at compile time, then alias it as `impl` so
// the public dispatch below stays free of repeated #if ladders.
#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
namespace camera_real {
auto init() -> bool;
auto shutdown() -> bool;
auto capture() -> camera::CaptureResult;
auto release() -> void;
auto profileName() -> const char*;
auto frameWidth() -> uint16_t;
auto frameHeight() -> uint16_t;
auto jpegQuality() -> uint8_t;
auto settings() -> camera::Settings;
auto applySettings(const camera::Settings& next) -> bool;
}  // namespace camera_real
namespace impl = camera_real;
#else
namespace camera_mock {
auto init() -> bool;
auto shutdown() -> bool;
auto capture() -> camera::CaptureResult;
auto release() -> void;
auto profileName() -> const char*;
auto frameWidth() -> uint16_t;
auto frameHeight() -> uint16_t;
auto jpegQuality() -> uint8_t;
auto settings() -> camera::Settings;
auto applySettings(const camera::Settings& next) -> bool;
}  // namespace camera_mock
namespace impl = camera_mock;
#endif

namespace camera {

auto init() -> bool { return impl::init(); }
auto shutdown() -> bool { return impl::shutdown(); }

auto capture() -> CaptureResult { return impl::capture(); }

auto release() -> void { impl::release(); }

auto profileName() -> const char* { return impl::profileName(); }

auto frameWidth() -> uint16_t { return impl::frameWidth(); }

auto frameHeight() -> uint16_t { return impl::frameHeight(); }

auto jpegQuality() -> uint8_t { return impl::jpegQuality(); }

auto settings() -> Settings { return impl::settings(); }

auto applySettings(const Settings& next) -> bool { return impl::applySettings(next); }

}  // namespace camera
