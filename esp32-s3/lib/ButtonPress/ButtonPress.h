#ifndef BUTTON_PRESS_H
#define BUTTON_PRESS_H

#include <cstdint>

namespace buttonPress {

// Result of classifying a button hold. `Idle` is the resting / mid-press state
// before any classification; `Short` is a release below the long-press
// threshold (reported exactly once at the release); `Long` is a hold that
// crossed the threshold (reported once and then stays `Long` until `reset()`).
enum class PressPhase : uint8_t { Idle, Short, Long };

// Function-pointer time source so unit tests can drive deterministic fake
// time without real `delay()`. Defaults to `millis()` when null.
using NowFn = uint32_t (*)();

// Begin a measurement from the wake instant. `held` is the current button
// level (true == pressed / LOW on the INPUT_PULLUP wiring used at
// `src/main.cpp:107`). A button held at wake seeds the timing reference so
// the very first `poll(true)` starts counting from this instant.
void begin(bool held);

// Poll once per loop iteration. `held` is the current raw button level. The
// returned phase transitions as follows:
//   - Pressing state, `held==true`, no threshold yet      → Idle
//   - Pressing state, `held==true`, threshold reached      → Long (sticky)
//   - Pressing state, `held==false` sustained >= debounce  → Short (one-shot)
//   - After Long fires / Short reports, state resets internally
//     on the next `poll` returning Idle, OR explicit `reset()`.
//
// Bounce guard: a `held` transition to `false` must be sustained for
// `setDebounceMsForTest`/default ms before `Short` is reported, so transient
// chatter does not false-trigger Short while the user is still pressing.
PressPhase poll(bool held);

// Reset to Idle. Safe to call any time; used between wake cycles and in tests.
void reset();

// Test hooks. Set the time source to a fake clock; set the threshold and
// debounce to small values so tests don't need real elapsed time. Default
// threshold and debounce come from `cfg::BUTTON_LONG_PRESS_MS` and
// `cfg::BUTTON_DEBOUNCE_MS` in `Config.h`.
void setNowFnForTest(NowFn fn);
void setThresholdMsForTest(uint32_t ms);
void setDebounceMsForTest(uint32_t ms);

// Restore test overrides to the production defaults.
void resetDefaultsForTest();

}  // namespace buttonPress

#endif  // BUTTON_PRESS_H