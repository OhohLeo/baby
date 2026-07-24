#include "ButtonPress.h"

#include <Arduino.h>  // for millis() default time source

#include "Config.h"

namespace buttonPress {

namespace {
// Internal state machine. Semantics:
//   Idle       — waiting for a press; `begin(true)` transitions to Pressing.
//   Pressing   — button is currently held; watching for threshold cross or
//                sustained release (debounced).
//   Fired      — threshold was crossed; phase is sticky `Long` until reset().
enum class State : uint8_t { Idle, Pressing, Fired };

State s_state = State::Idle;
uint32_t s_pressStartMs = 0;
uint32_t s_releaseStartMs = 0;

// Configurable timing. Defaults are the production constants so a firmware
// build uses the real thresholds; tests override via the *ForTest hooks.
uint32_t s_thresholdMs = cfg::BUTTON_LONG_PRESS_MS;
uint32_t s_debounceMs = cfg::BUTTON_DEBOUNCE_MS;

// Injectable time source. `nullptr` → `millis()`.
NowFn s_nowFn = nullptr;

inline uint32_t now() { return s_nowFn ? s_nowFn() : millis(); }

}  // namespace

void setNowFnForTest(NowFn fn) { s_nowFn = fn; }
void setThresholdMsForTest(uint32_t ms) { s_thresholdMs = ms; }
void setDebounceMsForTest(uint32_t ms) { s_debounceMs = ms; }

void resetDefaultsForTest() {
    s_nowFn = nullptr;
    s_thresholdMs = cfg::BUTTON_LONG_PRESS_MS;
    s_debounceMs = cfg::BUTTON_DEBOUNCE_MS;
}

void begin(bool held) {
    if (held) {
        s_state = State::Pressing;
        s_pressStartMs = now();
    } else {
        s_state = State::Idle;
        s_pressStartMs = 0;
    }
    s_releaseStartMs = 0;
}

void reset() {
    s_state = State::Idle;
    s_pressStartMs = 0;
    s_releaseStartMs = 0;
}

PressPhase poll(bool held) {
    switch (s_state) {
        case State::Pressing: {
            if (held) {
                // Cancel any pending release debounce — the user re-pressed.
                s_releaseStartMs = 0;
                if (now() - s_pressStartMs >= s_thresholdMs) {
                    s_state = State::Fired;
                    return PressPhase::Long;
                }
                return PressPhase::Idle;
            }
            // Bounce guard: require `held == false` to be sustained for the
            // debounce window before classifying as Short. Transient chatter
            // during the press does not false-trigger.
            if (s_releaseStartMs == 0) {
                s_releaseStartMs = now();
                return PressPhase::Idle;
            }
            if (now() - s_releaseStartMs >= s_debounceMs) {
                s_state = State::Idle;
                s_pressStartMs = 0;
                s_releaseStartMs = 0;
                return PressPhase::Short;
            }
            return PressPhase::Idle;
        }
        case State::Fired:
            // Sticky: Long stays reported until reset(). We don't auto-flip
            // to Short on late release because the threshold was crossed,
            // which is the long-press contract.
            return PressPhase::Long;
        case State::Idle:
        default:
            return PressPhase::Idle;
    }
}

}  // namespace buttonPress