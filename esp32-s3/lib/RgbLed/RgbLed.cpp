#include "RgbLed.h"

#include <Arduino.h>  // for millis()/delay() default time source + LEDC API

#include "Config.h"
#include "Logger.h"

namespace rgbLed {

namespace {

// ---------------------------------------------------------------------------
// Build-flag / config
// ---------------------------------------------------------------------------

#if defined(RGB_LED_COMMON_ANODE)
constexpr bool kCommonAnode = true;
#else
constexpr bool kCommonAnode = false;
#endif

// Logger tag (TAG_RGB) is defined in Logger.h next to the other module tags.

constexpr uint16_t kDutyMax = cfg::RGB_DUTY_MAX;

// Non-blocking cadence constants (esp32_spec.md §4.4 / §6).
constexpr uint32_t kCmdFlashMs = 100;       // single white command flash
constexpr uint32_t kAdvBlinkOnMs = 400;     // advertising blue blink on
constexpr uint32_t kAdvBlinkOffMs = 400;    // ... and off (50% duty cycle)
constexpr uint32_t kBootFlashMs = 150;      // blocking boot white flash
constexpr uint32_t kSelfTestBlinkMs = 200;  // blocking self-test red blink
constexpr int kSelfTestBlinks = 3;          // ... blinked this many times
constexpr uint32_t kFadeStepMs = 5;         // magenta fade step period
constexpr int kFadeStep = 5;                // 255 / 5 = 51 steps → ~255 ms total

// ---------------------------------------------------------------------------
// Module state (~12 B RAM; esp32_spec.md §4.7)
// ---------------------------------------------------------------------------

bool s_inited = false;         // init() is one-shot; don't retry per loop()
bool s_enabled = false;        // false after any ledcSetup / ledcAttachPin failure
bool s_forceInitFail = false;  // test seam + RGB_LED_FORCE_INIT_FAIL macro
State s_state = State::Off;
State s_preFlashState = State::Off;  // latched auto-revert target for CommandFlash
uint8_t s_advPhase = 0;              // 0 = off-half, 1 = on-half (BleAdvertising blink)
uint32_t s_stateMs = 0;              // millis() anchor for the current animation
uint8_t s_prevR = 0, s_prevG = 0, s_prevB = 0;
bool s_advBlinkLogged = false;  // emit "rgb: BLE advertising blink" once per entry

// Injectable time source. `nullptr` → `millis()`. Tests drive a fake clock.
NowFn s_nowFn = nullptr;

inline uint32_t now() { return s_nowFn ? s_nowFn() : millis(); }

// Map a 0..255 brightness to the physical LEDC duty, honoring common-anode.
inline uint8_t dutyFor(uint8_t brightness) {
    return kCommonAnode ? static_cast<uint8_t>(kDutyMax - brightness) : brightness;
}

// Write one brightness triple to the three LEDC channels. No-op when the LED
// is disabled (init failure) — keeps `tick()` / `setRGB()` transparent.
void writeChannels(uint8_t r, uint8_t g, uint8_t b) {
    if (!s_enabled) return;
    ledcWrite(cfg::RgbLedcChannels::CH_RED, dutyFor(r));
    ledcWrite(cfg::RgbLedcChannels::CH_GREEN, dutyFor(g));
    ledcWrite(cfg::RgbLedcChannels::CH_BLUE, dutyFor(b));
    s_prevR = r;
    s_prevG = g;
    s_prevB = b;
}

// Latch a steady state (`Off` / `BleConnected` / `BleAdvertising`) and write
// the steady duty. Does NOT log and does NOT reset `s_advBlinkLogged` — used
// by both `set()` (real entry, which resets the log flag separately) and
// `tick()`'s CommandFlash auto-revert (which must NOT spam the advertising
// log line on every PING-during-advertising).
void enterSteady(State next) {
    s_state = next;
    s_stateMs = now();
    s_advPhase = 0;
    if (next == State::BleConnected) {
        writeChannels(0, 0, static_cast<uint8_t>(kDutyMax));  // solid blue
    } else {
        // Off / BleAdvertising start dark; tick() flips the blue blink on.
        writeChannels(0, 0, 0);
    }
}

}  // namespace

// ---------------------------------------------------------------------------
// Test seams
// ---------------------------------------------------------------------------

void setNowFnForTest(NowFn fn) { s_nowFn = fn; }

void setForceInitFailForTest(bool forceFail) { s_forceInitFail = forceFail; }

void resetDefaultsForTest() {
    s_nowFn = nullptr;
    s_forceInitFail = false;
    s_inited = false;
    s_enabled = false;
    s_state = State::Off;
    s_preFlashState = State::Off;
    s_advPhase = 0;
    s_stateMs = 0;
    s_prevR = s_prevG = s_prevB = 0;
    s_advBlinkLogged = false;
}

// ---------------------------------------------------------------------------
// init / setRGB
// ---------------------------------------------------------------------------

void init() {
    if (s_inited) return;  // one-shot; don't retry per loop()

    bool forceFail = s_forceInitFail;
#if defined(RGB_LED_FORCE_INIT_FAIL)
    forceFail = true;
#endif
    if (forceFail) {
        LOG_WARNING(TAG_RGB, "rgb: channel init failed; LED disabled");
        s_enabled = false;
        s_inited = true;  // don't retry
        return;
    }

    auto attach = [](uint8_t pin, uint8_t ch) {
        // v2 ledcSetup returns the actual freq; 0 means config failed.
        const uint32_t actual = ledcSetup(ch, cfg::RGB_PWM_FREQ_HZ, cfg::RGB_PWM_RES_BITS);
        if (actual == 0) return false;
        ledcAttachPin(pin, ch);
        return true;
    };
    const bool ok = attach(cfg::RgbPins::RGB_R, cfg::RgbLedcChannels::CH_RED) &&
                    attach(cfg::RgbPins::RGB_G, cfg::RgbLedcChannels::CH_GREEN) &&
                    attach(cfg::RgbPins::RGB_B, cfg::RgbLedcChannels::CH_BLUE);
    if (!ok) {
        LOG_WARNING(TAG_RGB, "rgb: channel init failed; LED disabled");
        s_enabled = false;
        s_inited = true;  // don't retry every loop()
        return;
    }
    s_enabled = true;
    s_inited = true;
    LOG_INFO(TAG_RGB, "rgb: init ok (ch r=%u g=%u b=%u)",
             static_cast<unsigned>(cfg::RgbLedcChannels::CH_RED),
             static_cast<unsigned>(cfg::RgbLedcChannels::CH_GREEN),
             static_cast<unsigned>(cfg::RgbLedcChannels::CH_BLUE));
    setRGB(0, 0, 0);
}

void setRGB(uint8_t r, uint8_t g, uint8_t b) { writeChannels(r, g, b); }

// ---------------------------------------------------------------------------
// State transitions
// ---------------------------------------------------------------------------

void set(State next) {
    // Disabled LED is transparent: no blocking delay, no log, no state change.
    // feature.md §2 "LED does not become a boot blocker" + §4.9 guardrail.
    if (!s_enabled) return;

    switch (next) {
        case State::BootFlash: {
            s_state = next;
            s_stateMs = now();
            setRGB(255, 255, 255);
            LOG_INFO(TAG_RGB, "rgb: boot flash");
            delay(kBootFlashMs);
            setRGB(0, 0, 0);
            break;
        }
        case State::SelfTestFail: {
            s_state = next;
            s_stateMs = now();
            LOG_INFO(TAG_RGB, "rgb: self-test FAIL, blinking red x %d", kSelfTestBlinks);
            for (int i = 0; i < kSelfTestBlinks; ++i) {
                setRGB(static_cast<uint8_t>(kDutyMax), 0, 0);
                delay(kSelfTestBlinkMs);
                setRGB(0, 0, 0);
                delay(kSelfTestBlinkMs);
            }
            break;
        }
        case State::BleAdvertising:
            // Real entry (from onBleAdvertisingStart): reset the log flag so
            // `tick()` emits the §6 advertising-blink line once on entry.
            s_advBlinkLogged = false;
            enterSteady(next);
            break;
        case State::BleConnected:
        case State::Off:
            enterSteady(next);
            break;
        case State::CommandFlash:
            // Direct set() of CommandFlash does not latch a pre-flash state;
            // prefer flashCommand(). Auto-revert falls back to BleConnected.
            s_preFlashState = State::BleConnected;
            s_state = next;
            s_stateMs = now();
            setRGB(255, 255, 255);
            break;
        case State::SleepFade:
            // SleepFade is exposed via fadeToSleep() (blocking). Direct
            // set() just latches the state; the fade is not run here.
            s_state = next;
            s_stateMs = now();
            break;
    }
}

void flashCommand() {
    if (!s_enabled) return;
    // Latch the auto-revert target: remembers whether the LED was
    // BleConnected or BleAdvertising before the flash, so tick() restores
    // that exact state when the flash ends. Correctly handles
    // PING-during-advertising AND PING-while-connected (esp32_spec.md §4.4).
    if (s_state == State::BleConnected || s_state == State::BleAdvertising) {
        s_preFlashState = s_state;
    }
    s_state = State::CommandFlash;
    s_stateMs = now();
    setRGB(255, 255, 255);
    LOG_INFO(TAG_RGB, "rgb: command flash");
}

// ---------------------------------------------------------------------------
// BLE lifecycle convenience setters
// ---------------------------------------------------------------------------

void onBleConnected() {
    if (!s_enabled) return;
    set(State::BleConnected);
    LOG_INFO(TAG_RGB, "rgb: BLE connected (solid blue)");
}

void onBleDisconnected() {
    if (!s_enabled) return;
    // Caller re-starts advertising on disconnect; mirror that into the LED.
    set(State::BleAdvertising);
}

void onBleAdvertisingStart() {
    if (!s_enabled) return;
    set(State::BleAdvertising);
}

void onBleAdvertisingStop() {
    // Idempotent / no-op-safe for the teardown path where the fade already
    // ran. Don't fight a SleepFade/Off in progress.
    if (!s_enabled) return;
    if (s_state == State::SleepFade || s_state == State::Off) return;
    set(State::Off);
}

// ---------------------------------------------------------------------------
// Pre-sleep fade (blocking)
// ---------------------------------------------------------------------------

void fadeToSleep() {
    if (!s_enabled) return;
    LOG_INFO(TAG_RGB, "rgb: magenta fade-out");
    s_state = State::SleepFade;
    s_stateMs = now();
    // Magenta = R + B full, G 0. Fade all three 255→0 in step 5 every 5 ms.
    for (int v = static_cast<int>(kDutyMax); v >= 0; v -= kFadeStep) {
        setRGB(static_cast<uint8_t>(v), 0, static_cast<uint8_t>(v));
        delay(kFadeStepMs);
    }
    setRGB(0, 0, 0);
}

// ---------------------------------------------------------------------------
// Non-blocking animation pump
// ---------------------------------------------------------------------------

void tick() {
    if (!s_enabled) return;
    const uint32_t t = now();
    switch (s_state) {
        case State::BleAdvertising: {
            // §6: emit the advertising-blink line ONCE on entering the state,
            // not on every phase flip. The flag is reset by set(BleAdvertising)
            // (real entry); the CommandFlash auto-revert path uses
            // enterSteady() directly so it does NOT re-log on every PING.
            if (!s_advBlinkLogged) {
                LOG_INFO(TAG_RGB, "rgb: BLE advertising blink");
                s_advBlinkLogged = true;
            }
            const uint32_t phaseLen = s_advPhase ? kAdvBlinkOnMs : kAdvBlinkOffMs;
            if (t - s_stateMs >= phaseLen) {
                s_advPhase ^= 1;
                s_stateMs = t;
                // Blue blink: blue on during the on-half, dark during off-half.
                writeChannels(0, 0, s_advPhase ? static_cast<uint8_t>(kDutyMax) : 0);
            }
            break;
        }
        case State::CommandFlash:
            if (t - s_stateMs >= kCmdFlashMs) {
                // Auto-revert to the latched pre-flash state. enterSteady()
                // (not set()) so the advertising log flag is not reset.
                enterSteady(s_preFlashState);
            }
            break;
        default:
            // Off / BleConnected / BootFlash / SelfTestFail / SleepFade are
            // not animated by tick() (esp32_spec.md §4.4).
            break;
    }
}

// ---------------------------------------------------------------------------
// Test accessors
// ---------------------------------------------------------------------------

State stateForTest() { return s_state; }

void dutiesForTest(uint8_t& r, uint8_t& g, uint8_t& b) {
    r = s_prevR;
    g = s_prevG;
    b = s_prevB;
}

}  // namespace rgbLed