#include "DeepSleep.h"

#include <cstdio>

namespace deepsleep {

void generateFilename(char* buffer, size_t bufferSize, int32_t count) {
    snprintf(buffer, bufferSize, "%s/photo_%06ld.jpg", cfg::PHOTO_DIR, static_cast<long>(count));
}

}  // namespace deepsleep
