#include <string>

// cppcheck-suppress unusedFunction
auto getFirmwareRevision() -> std::string {
    return "v1.0.0";
}

// cppcheck-suppress unusedFunction
auto getHardwareRevision() -> std::string {
    return "esp32-s3-devkitc-1";
}