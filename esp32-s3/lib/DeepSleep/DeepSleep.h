#ifndef DEEPSLEEP_H
#define DEEPSLEEP_H

#include <cstddef>
#include <cstdint>

#include "Config.h"

// Pure (hardware-independent) helpers for the deep-sleep lifecycle. Kept in a
// library so both the firmware (`src/main.cpp`) and the unit tests link against
// the *same* implementation instead of re-deriving the filename format and
// wake bitmask in each test.
namespace deepsleep {

// EXT1 wake mask for the shutter button (single bit for the button GPIO).
constexpr uint64_t BUTTON_PIN_BITMASK = 1ULL << cfg::ButtonPins::BUTTON;

// Builds "<PHOTO_DIR>/photo_<count>.jpg" with the counter zero-padded to 6
// digits. Truncates safely if the buffer is too small.
void generateFilename(char* buffer, size_t bufferSize, int32_t count);

}  // namespace deepsleep

#endif  // DEEPSLEEP_H
