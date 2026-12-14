#include "RgbLed.h"

#include <cmath>

#include <Arduino.h>  // for millis()/delay() default time source + LEDC API
#include <driver/gpio.h>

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
constexpr uint32_t kCmdFlashMs = 100;       // single yellow command flash
constexpr uint32_t kBatteryBreathPeriodMs = 4000;  // battery cue cadence
constexpr uint32_t kBatteryBreathMs = 1500;        // smooth dip / rise duration
constexpr uint32_t kAdvBlinkOnMs = 400;     // advertising blue blink on
constexpr uint32_t kAdvBlinkOffMs = 400;    // ... and off (50% duty cycle)
constexpr uint32_t kWifiBlinkOnMs = 400;    // Wi-Fi provisioning green blink on
constexpr uint32_t kWifiBlinkOffMs = 400;   // ... and off (50% duty cycle)
constexpr uint32_t kSelfTestBlinkMs = 200;  // blocking self-test red blink
constexpr int kSelfTestBlinks = 3;          // ... blinked this many times
constexpr uint32_t kFadeStepMs = 5;         // magenta fade step period
constexpr int kFadeStep = 5;                // 255 / 5 = 51 steps → ~255 ms total
constexpr uint8_t kPins[] = {cfg::RgbPins::RGB_R, cfg::RgbPins::RGB_G, cfg::RgbPins::RGB_B};
constexpr uint8_t kOffLevel = kCommonAnode ? HIGH : LOW;

// ---------------------------------------------------------------------------
// Module state (~12 B RAM; esp32_spec.md §4.7)
// ---------------------------------------------------------------------------

bool s_inited = false;         // init() is one-shot; don't retry per loop()
bool s_enabled = false;        // false after any ledcSetup / ledcAttachPin failure
bool s_forceInitFail = false;  // test seam + RGB_LED_FORCE_INIT_FAIL macro
State s_state = State::Off;
State s_preFlashState = State::Off;  // latched auto-revert target for CommandFlash
uint8_t s_advPhase = 0;              // 0 = off-half, 1 = on-half (blink animations)
uint32_t s_stateMs = 0;              // millis() anchor for the current animation
uint8_t s_prevR = 0, s_prevG = 0, s_prevB = 0;
uint8_t s_requestedR = 0, s_requestedG = 0, s_requestedB = 0;
battery::Cue s_batteryCue = battery::Cue::None;
uint32_t s_batteryStartMs = 0;
bool s_advBlinkLogged = false;   // emit advertising blink log once per entry
bool s_wifiBlinkLogged = false;  // emit Wi-Fi provisioning blink log once

// Injectable time source. `nullptr` → `millis()`. Tests drive a fake clock.
NowFn s_nowFn = nullptr;

inline uint32_t now() { return s_nowFn ? s_nowFn() : millis(); }

inline bool wifiOwnsLed() {
    return s_state == State::WifiConnected || s_state == State::WifiProvisioning;
}

// Map a 0..255 brightness to the physical LEDC duty, honoring common-anode.
inline uint8_t dutyFor(uint8_t brightness) {
    return kCommonAnode ? static_cast<uint8_t>(kDutyMax - brightness) : brightness;
}

// Write one brightness triple to the three LEDC channels. No-op when the LED
// is disabled (init failure) — keeps `tick()` / `setRGB()` transparent.
void writeChannels(uint8_t r, uint8_t g, uint8_t b) {
    if (!s_enabled) return;
    s_requestedR = r;
    s_requestedG = g;
    s_requestedB = b;
    // Battery cue: a slow, soothing breath over the connection colour, never
    // masking it. Charging dips the colour to dark (white rising from dark when
    // no colour is shown); low battery leans towards red. Startup errors and
    // the sleep fade keep the whole LED.
    if (s_state != State::SelfTestFail && s_state != State::SleepFade &&
        s_batteryCue != battery::Cue::None) {
        const uint32_t phase = (now() - s_batteryStartMs) % kBatteryBreathPeriodMs;
        if (phase < kBatteryBreathMs) {
            const float depth = std::sin(static_cast<float>(M_PI) * static_cast<float>(phase) /
                                         static_cast<float>(kBatteryBreathMs));
            const auto mix = [depth](uint8_t from, uint8_t to) {
                return static_cast<uint8_t>(std::lround(from + (to - from) * depth));
            };
            if (s_batteryCue == battery::Cue::Low) {
                r = mix(r, 255);
                g = mix(g, 0);
                b = mix(b, 0);
            } else if (s_state == State::Off) {
                r = g = b = mix(0, 255);
            } else {
                r = mix(r, 0);
                g = mix(g, 0);
                b = mix(b, 0);
            }
        }
    }
    ledcWrite(cfg::RgbLedcChannels::CH_RED, dutyFor(r));
    ledcWrite(cfg::RgbLedcChannels::CH_GREEN, dutyFor(g));
    ledcWrite(cfg::RgbLedcChannels::CH_BLUE, dutyFor(b));
    s_prevR = r;
    s_prevG = g;
    s_prevB = b;
}

// Latch a steady / blink-start state and write the matching duty. Does NOT
// log and does NOT reset blink log flags — used by both `set()` (real entry)
// and `tick()`'s CommandFlash auto-revert.
void enterSteady(State next) {
    s_state = next;
    s_stateMs = now();
    s_advPhase = 0;
    if (next == State::BleConnected) {
        writeChannels(0, 0, static_cast<uint8_t>(kDutyMax));  // solid blue
    } else if (next == State::WifiConnected) {
        writeChannels(0, static_cast<uint8_t>(kDutyMax), 0);  // solid green
    } else {
        // Off / BleAdvertising / WifiProvisioning start dark; tick() blinks.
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
    s_requestedR = s_requestedG = s_requestedB = 0;
    s_batteryCue = battery::Cue::None;
    s_batteryStartMs = 0;
    s_advBlinkLogged = false;
    s_wifiBlinkLogged = false;
}

// ---------------------------------------------------------------------------
// init / setRGB
// ---------------------------------------------------------------------------

void init() {
    if (s_inited) return;  // one-shot; don't retry per loop()

    // Restore a known off level before releasing the pads retained across
    // deep sleep. PWM is attached only after its off duty is configured.
    for (uint8_t pin : kPins) {
        digitalWrite(pin, kOffLevel);
        pinMode(pin, OUTPUT);
        (void)gpio_hold_dis(static_cast<gpio_num_t>(pin));
    }
    gpio_deep_sleep_hold_dis();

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
        ledcWrite(ch, dutyFor(0));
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
        case State::WifiProvisioning:
            s_wifiBlinkLogged = false;
            enterSteady(next);
            break;
        case State::BleConnected:
        case State::WifiConnected:
        case State::Off:
            enterSteady(next);
            break;
        case State::CommandFlash:
            // Direct set() of CommandFlash does not latch a pre-flash state;
            // prefer flashCommand(). Auto-revert falls back to BleConnected.
            s_preFlashState = State::BleConnected;
            s_state = next;
            s_stateMs = now();
            setRGB(255, 255, 0);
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
    // Latch the auto-revert target so tick() restores the exact prior visual.
    if (s_state == State::BleConnected || s_state == State::BleAdvertising ||
        s_state == State::WifiConnected || s_state == State::WifiProvisioning) {
        s_preFlashState = s_state;
    }
    s_state = State::CommandFlash;
    s_stateMs = now();
    setRGB(255, 255, 0);
    LOG_INFO(TAG_RGB, "rgb: command flash");
}

// ---------------------------------------------------------------------------
// BLE lifecycle convenience setters
// ---------------------------------------------------------------------------

void onBleConnected() {
    if (!s_enabled) return;
    // Wi-Fi green owns the LED while STA/AP is up or provisioning.
    if (wifiOwnsLed()) return;
    set(State::BleConnected);
    LOG_INFO(TAG_RGB, "rgb: BLE connected (solid blue)");
}

void onBleDisconnected() {
    if (!s_enabled) return;
    if (wifiOwnsLed()) return;
    // Caller re-starts advertising on disconnect; mirror that into the LED.
    set(State::BleAdvertising);
}

void onBleAdvertisingStart() {
    if (!s_enabled) return;
    if (wifiOwnsLed()) return;
    set(State::BleAdvertising);
}

void onBleAdvertisingStop() {
    // Idempotent / no-op-safe for the teardown path where the fade already
    // ran. Don't fight a SleepFade/Off / Wi-Fi visual in progress.
    if (!s_enabled) return;
    if (s_state == State::SleepFade || s_state == State::Off) return;
    if (wifiOwnsLed()) return;
    set(State::Off);
}

// ---------------------------------------------------------------------------
// Wi-Fi lifecycle convenience setters
// ---------------------------------------------------------------------------

void onWifiProvisioning() {
    if (!s_enabled) return;
    set(State::WifiProvisioning);
    LOG_INFO(TAG_RGB, "rgb: Wi-Fi provisioning blink (green)");
}

void onWifiConnected() {
    if (!s_enabled) return;
    set(State::WifiConnected);
    LOG_INFO(TAG_RGB, "rgb: Wi-Fi connected (solid green)");
}

void onWifiIdle(bool bleCentralConnected) {
    if (!s_enabled) return;
    if (bleCentralConnected) {
        set(State::BleConnected);
        LOG_INFO(TAG_RGB, "rgb: Wi-Fi idle → BLE connected (solid blue)");
    } else {
        set(State::BleAdvertising);
        LOG_INFO(TAG_RGB, "rgb: Wi-Fi idle → BLE advertising blink");
    }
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

void setBatteryCue(battery::Cue cue) {
    if (s_batteryCue == cue) return;
    s_batteryCue = cue;
    s_batteryStartMs = now();
    writeChannels(s_requestedR, s_requestedG, s_requestedB);
}

void prepareForSleep(bool white) {
    set(State::Off);
    s_enabled = false;  // late lifecycle callbacks must not relight the LED
    for (uint8_t pin : kPins) {
        // LEDC stops in deep sleep. Hold a static GPIO level instead of
        // retaining a PWM signal whose peripheral clock will disappear.
        // Preset the GPIO output level BEFORE detaching PWM: the pad falls back
        // to that register, so a common-anode LED never sees a stray LOW.
        const int level = white ? !kOffLevel : kOffLevel;
        digitalWrite(pin, level);
        ledcDetachPin(pin);
        pinMode(pin, OUTPUT);
        // Preload before releasing a prior probe's held output.
        (void)gpio_hold_dis(static_cast<gpio_num_t>(pin));
        if (gpio_hold_en(static_cast<gpio_num_t>(pin)) != ESP_OK) {
            LOG_WARNING(TAG_RGB, "rgb: could not hold pin %u off during sleep", pin);
        }
    }
    gpio_deep_sleep_hold_en();
}

// ---------------------------------------------------------------------------
// Non-blocking animation pump
// ---------------------------------------------------------------------------

void tick() {
    if (!s_enabled) return;
    const uint32_t t = now();
    writeChannels(s_requestedR, s_requestedG, s_requestedB);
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
        case State::WifiProvisioning: {
            if (!s_wifiBlinkLogged) {
                // Entry log is also emitted from onWifiProvisioning(); keep
                // tick silent after the first pump so we don't double-spam.
                s_wifiBlinkLogged = true;
            }
            const uint32_t phaseLen = s_advPhase ? kWifiBlinkOnMs : kWifiBlinkOffMs;
            if (t - s_stateMs >= phaseLen) {
                s_advPhase ^= 1;
                s_stateMs = t;
                // Green blink: green on during the on-half, dark during off-half.
                writeChannels(0, s_advPhase ? static_cast<uint8_t>(kDutyMax) : 0, 0);
            }
            break;
        }
        case State::CommandFlash:
            if (t - s_stateMs >= kCmdFlashMs) {
                // Auto-revert to the latched pre-flash state. enterSteady()
                // (not set()) so blink log flags are not reset.
                enterSteady(s_preFlashState);
            }
            break;
        default:
            // Off / BleConnected / WifiConnected / SelfTestFail /
            // SleepFade are not animated by tick() (esp32_spec.md §4.4).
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
