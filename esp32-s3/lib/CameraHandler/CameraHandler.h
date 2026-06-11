#pragma once

#include <cstddef>
#include <cstdint>

namespace camera {

struct CaptureResult {
    const uint8_t* data;
    size_t length;
    bool valid;
};

bool init();
CaptureResult capture();
void release();
const char* profileName();

}
