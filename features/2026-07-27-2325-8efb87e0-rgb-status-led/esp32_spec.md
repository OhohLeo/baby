---
spec: esp32
id: 2026-07-27-2325-8efb87e0-rgb-status-led
title: RGB status indicator LED for ESP32-S3 device lifecycle
status: agreed
objection_count: 0
created: 2026-07-27
---

# ESP32 Review

## 1. Verdict

**Feasible — no active objections.** The feature introduces a small,
self-contained `RgbLed` module under `esp32-s3/lib/RgbLed/` that drives
three discrete GPIO pins with the Arduino-ESP32 v3 LEDC peripheral and
hooks into the existing device lifecycle transitions already present in
`esp32-s3/src/main.cpp` (boot/self-test, BLE advertising start/stop,
connect, command write, capture, deep-sleep). It adds **no contract
surface**: no new GATT characteristic, UUID, Command opcode, Status token,
HTTP route, or schema. `/contracts/ble/gatt-profile.yaml` and
`/contracts/http/openapi.yaml` are untouched, exactly as feature.md §2
requires.

The key feasibility findings:

- **No pin collisions.** Proposed pins GPIO 48 (R) / 47 (G) / 21 (B) are
  unused by the firmware and off every existing bus — verified against
  `esp32-s3/lib/CameraHandler/CameraReal.cpp:13-29` (the camera
  pin matrix: XCLK=15, SCCB SDA=4 / SCL=5, Y2–Y9 = {11, 9, 8, 10, 12,
  18, 17, 16}, VSYNC=6, HREF=7, PCLK=13, PWDN/RESET=-1),
  `esp32-s3/include/Config.h:13-17,21-23` (SD_MMC = 38/39/40, button =
  0), and a repo-wide grep for GPIO 21 / 47 / 48 (zero hits outside this
  spec). They are not ESP32-S3 strapping pins (strap pins are 0/3/45/46)
  and not the SPI-flash/QIO-PSRAM pins internal to the WROOM module.
- **LEDC channel conflict DETECTED and resolved.** The user-supplied
  channel assignment CH_RED=0 / CH_GREEN=1 / CH_BLUE=2 collides with the
  camera. `esp_camera` (CameraReal.cpp:54-55) programs
  `config.ledc_channel = LEDC_CHANNEL_0` and `config.ledc_timer =
  LEDC_TIMER_0` to generate the 20 MHz XCLK on GPIO 15. On the ESP32-S3
  all LEDC channels are low-speed and the Arduino-ESP32 v3 helper
  `ledcAttachChannel` binds channel N to timer N/2 — i.e. channels 0
  *and* 1 share timer 0. Attaching the RGB red/green channels (5 kHz,
  8-bit) to channel 0 or 1 would silently reconfigure timer 0 and break
  the camera XCLK (the context7 docs confirm: "the provided frequency
  and resolution values will be ignored if the specified channel is
  already configured"). This spec therefore assigns the LED to channels
  **4 (R) / 5 (G) / 6 (B)** — channels 4/5 share timer 2 and channel 6
  uses timer 3, all independent of the camera's timer 0 and from each
  other; the three channels all run at the same 5 kHz / 8-bit pair so
  sharing timers is harmless. See §3.
- **No memory / power regression.** New RAM state is one
  `enum class State` + a handful of `uint32_t` milestone timestamps +
  a `bool` initialized flag (≈ 12 B), all `static` inside the `RgbLed`
  module. No heap, no new FreeRTOS task, no ISR. Continuous LED draw at
  full white (3 × ~10 mA on a discrete SMD RGB LED) is ~30 mA — well
  under the 100 mA continuous ceiling, and the LED is off (duty 0) for
  the bulk of the deep-sleep window. See §3 / §4.
- **Non-blocking design preserved.** Only the boot white flash, the
  self-test red failure blink, and the magenta fade-out run with
  blocking `delay()`, because they execute in `setup()` before `loop()`
  starts or in the pre-sleep/halt path where the main task has nothing
  else to pump (feature.md §2 error-handling). The advertising blink and
  the command-flash feedback are `millis()`-based, pumped by a single
  `rgbLed::tick()` call per `loop()` iteration — no `delay()` in the
  hot path. The split is documented in §4.4.
- **Wokwi simulation feasible.** Wokwi ships a `wokwi-rgb-led` part
  (verified via docs.wokwi.com — pin names R/G/B/COM, `common`
  attribute default `"anode"`, settable to `"cathode"`). The diagram
  gets one `wokwi-rgb-led` part plus three GPIO wires; the Arduino-ESP32
  LEDC calls work under the Wokwi CLI (the Wokwi simulator emulates
  `ledcAttachChannel` / `ledcWrite`). The Wokwi sim branch in
  `main.cpp:342-353` exercises `simulateDeepSleep()` + `capturePhoto()`
  and the LED's sleep path hooks there, so the magenta fade and
  post-sleep off state are visible in sim.
- **Contract unchanged.** Cross-checked feature.md §2 against
  `/contracts/ble/gatt-profile.yaml`: the LED produces *no* over-the-air
  payload, no new characteristic, no new opcode. The Command write hook
  is a side-effect of the existing `a1b2c3d4-...5679` write listener —
  the LED listens, the wire bytes are unchanged. No app-visible behavior
  is introduced; the UI side needs no change and no objection from
  `@ui` is expected.

## 2. Active Objections

_None._

The feature contract (`feature.md` §2) does not pin GPIO pin numbers,
PWM channels, frequency, resolution, polarity, or timing cadences —
feature.md §5 explicitly defers all of those to this spec. There is
therefore no contract-level quantity to object to. The one genuine
hardware concern the user-supplied implementation detail raised (LEDC
channels 0/1/2 colliding with the camera XCLK timer) is a technical
detail resolved here in §3 / §4; it is not a feature.md incompatibility.

## 3. Hardware / Pin / PWM Plan

### 3.1 GPIO assignment

| Color | GPIO | LEDC channel | Timer (auto) | Notes                       |
|-------|------|--------------|--------------|-----------------------------|
| R     | 48   | CH_RED=4     | timer 2      | shares timer 2 with green  |
| G     | 47   | CH_GREEN=5   | timer 2      | shares timer 2 with red     |
| B     | 21   | CH_BLUE=6    | timer 3      | independent timer          |

Constants (added to `esp32-s3/include/Config.h`):

```cpp
namespace cfg {
enum RgbPins : uint8_t {
    RGB_R = 48,
    RGB_G = 47,
    RGB_B = 21,
};
enum RgbLedcChannels : uint8_t {
    CH_RED   = 4,   // timer 2 — off the camera's LEDC_CHANNEL_0 / TIMER_0
    CH_GREEN = 5,   // timer 2 — same freq, harmless share
    CH_BLUE  = 6,   // timer 3 — independent
};
constexpr uint32_t RGB_PWM_FREQ_HZ = 5000;   // 5 kHz
constexpr uint8_t  RGB_PWM_RES_BITS = 8;    // 0–255 duty
constexpr uint16_t RGB_DUTY_MAX = 255;
}  // namespace cfg
```

### 3.2 Conflict analysis

- **Camera bus** (`CameraReal.cpp:13-29`): uses GPIO 4, 5, 6, 7, 8, 9,
  10, 11, 12, 13, 15, 16, 17, 18. **No collision** with 21 / 47 / 48.
  Additionally, the camera *drives* `LEDC_CHANNEL_0` / `LEDC_TIMER_0`
  at 20 MHz for XCLK (CameraReal.cpp:54-55). The RGB channels 4 / 5 / 6
  bind to timers 2 / 3 and therefore do NOT touch the camera's timer 0.
  See §1 / §3.3.
- **SD_MMC** (`Config.h:13-17`): GPIO 38 / 39 / 40 (CMD/CLK/D0).
  **No collision.**
- **Shutter button** (`Config.h:21-23`): GPIO 0. **No collision.** GPIO 0
  is also an ESP32-S3 strapping pin (boot mode); the RGB pins are not.
- **Strapping pins**: 0 / 3 / 45 / 46. **No collision** with 21 / 47 / 48.
- **SPI flash / QIO-PSRAM** (internal to the WROOM module): pins 26–32
  on the module. **No collision.**
- **I2C / SPI peripherals**: the project has no `Wire`/`SPI` bus
  initialized outside the camera SCCB (which uses the camera's own
  SCCB-over-matrix, not Arduino `Wire`). **No collision.**
- **Repo-wide grep** for `21`, `47`, `48` as pin numbers in
  `esp32-s3/src` and `esp32-s3/lib`: only matches the camera comment at
  `CameraReal.cpp:35` and the SD_MMC constants — no firmware references
  to GPIO 21 / 47 / 48 as pins. **No collision.**
- **LEDC budget**: ESP32-S3 has 8 low-speed LEDC channels (0–7) and 4
  timers (0–3). Channels in use today: 0 (camera XCLK). This feature
  adds 4 / 5 / 6. Total = 4 of 8 channels, 3 of 4 timers used.
  **No exhaustion.**

### 3.3 LEDC channel choice rationale (deviation from user-supplied plan)

The user-supplied reference snippet used CH_RED=0 / CH_GREEN=1 /
CH_BLUE=2. That collides with the camera: `esp_camera_init`
(`CameraReal.cpp:79`) configures `LEDC_CHANNEL_0` + `LEDC_TIMER_0` for
the 20 MHz XCLK on GPIO 15. The Arduino-ESP32 v3 `ledcAttachChannel`
helper (per context7-verified docs: `/espressif/arduino-esp32` LEDC
reference) binds channel N to timer N/2 — so channels 0 and 1 both
drive timer 0. Re-programming channel 0 OR 1 to 5 kHz / 8-bit would
silently overwrite the camera's timer-0 configuration and break XCLK,
which in turn fails every `camera::capture()` call. Channels 4 / 5 / 6
use timers 2 / 3, fully isolated from timer 0. **The channels are
reassigned to 4 / 5 / 6 in this spec; the user-supplied channel
numbers are NOT used.** This is a deviation *inside* esp32_spec.md
(feature.md does not pin them), so it requires no `@main` escalation.

### 3.4 LED drive polarity

The Wokwi `wokwi-rgb-led` part defaults to **common-anode** (the COM
pin ties to +3.3 V and each channel turns ON when the GPIO sinks
current, i.e. PWM duty = `255 − brightness`). Discrete breakout RGB
LEDs are most commonly common-cathode (COM to GND, duty = brightness).
The `RgbLed` module uses a build flag to pick the inversion behaviour:

```cpp
// Default: common-cathode (duty == brightness).
// Set -DRGB_LED_COMMON_ANODE at build time to invert (duty == 255 - brightness),
// which is what the Wokwi wokwi-rgb-led default ("anode") requires.
#if defined(RGB_LED_COMMON_ANODE)
  static constexpr bool kCommonAnode = true;
#else
  static constexpr bool kCommonAnode = false;
#endif
```

`setRGB(r, g, b)` then maps a 0–255 brightness triple to the physical
duty:

```cpp
inline uint8_t dutyFor(uint8_t brightness) {
    return kCommonAnode ? static_cast<uint8_t>(RGB_DUTY_MAX - brightness)
                        : brightness;
}
```

The Wokwi env in `platformio.ini:50-58` therefore adds
`-DRGB_LED_COMMON_ANODE` (matches Wokwi's default `wokwi-rgb-led`
attribute); the `realhw` env leaves it undefined to match a wired
common-cathode discrete LED, but documents in a comment how to flip it
if the physical LED turns out common-anode. The polarity is purely a
device-side wiring decision — it does not change the visual states, the
cadences, or anything the app sees.

### 3.5 Power

- A typical discrete SMD RGB LED draws ~10 mA per channel at full
  brightness (≈ 3.2 V / 220 Ω-ish interpretation, board-dependent). Full
  white ≈ 30 mA, far below the 100 mA continuous ceiling.
- During deep sleep all three channels are explicitly set to duty 0 in
  `enterDeepSleep*()` (the LED goes off as part of the magenta fade-out
  trailing edge), and the GPIOs aren't re-driven by any RTC peripheral,
  so they leak no extra sleep current.

## 4. Implementation Plan

> All technical details excluded from `feature.md` live here. Concrete
> enough that `implement-feature` can execute without re-deriving it.

### 4.1 Files to create or modify

| File | Action | Purpose |
|------|--------|---------|
| `esp32-s3/lib/RgbLed/RgbLed.h`  | new    | Public API: `enum class State`, `init`, `setRGB`, `tick`, state setters |
| `esp32-s3/lib/RgbLed/RgbLed.cpp`| new    | LEDC setup, non-blocking `millis()` blinker, blocking fade/flash helpers |
| `esp32-s3/include/Config.h`     | modify | Add `cfg::RgbPins`, `cfg::RgbLedcChannels`, `cfg::RGB_PWM_FREQ_HZ`, `cfg::RGB_PWM_RES_BITS`, `cfg::RGB_DUTY_MAX`, timing constants |
| `esp32-s3/src/main.cpp`         | modify | Call `rgbLed::init()` early in `setup()`; hook the boot flash, self-test result, BLE advertising start/stop, connect/disconnect, command-write, capturePhoto, `enterDeepSleepWithNotice` / `shutdownRadiosAndDeepSleep` / `simulateDeepSleep` |
| `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp` | modify (optional) | Add a small `onConnect` / `onDisconnect` notification hook OR re-use the existing callbacks already in `main.cpp` — see §4.5 |
| `esp32-s3/tests/unit/test_rgb_led/test_rgb_led.cpp` | new | Unity host tests for the `tick()` non-blocking blinker state machine (LED stubbed, no LEDC) |
| `esp32-s3/diagram.json`         | modify | Add `wokwi-rgb-led` part wired to GPIO 47 / 48 / 21 and the COM pin to 3V3 |
| `esp32-s3/platformio.ini`       | modify | Add `-DRGB_LED_COMMON_ANODE` to the `env:wokwi` build flags |

**Unchanged:** `/contracts/ble/gatt-profile.yaml`, `/contracts/http/openapi.yaml`,
all `BleConnectivity` *characteristic* registration (no new UUID), `BleCommandParser.*`,
`BleLogStreaming.*`, `DeepSleep.*`, `ButtonPress.*`, `HttpServer.*`,
`MdnsManager.*`, `WifiManager.*`, `Storage.*`, `CameraHandler.*`, and
anything under `ui/` or `contracts/`.

### 4.2 GATT / HTTP surface

**No change.** The LED reacts to existing lifecycle transitions; it does
not emit or parse any over-the-air frame. The existing surfaces it
*observes*:

- Command: `a1b2c3d4-1234-5678-9abc-def012345679` (write) —
  `/contracts/ble/gatt-profile.yaml:40-43`. The LED's command-flash hook
  fires from inside `handleBleCommand` (`main.cpp:74`) at entry, before
  the `parse()` switch — every Command write produces exactly one white
  flash, including the photo-capture command path which is *not* a
  Command opcode (capture is triggered by a button press; see §4.5).
  Per feature.md §2, capture is intentionally not visually distinguished
  from other Command writes.
- Status: `a1b2c3d4-1234-5678-9abc-def01234567a` (notify) — unchanged.

The transition *into* deep sleep already emits `GOING_TO_SLEEP` on the
Status characteristic (`main.cpp:476-481`, `enterDeepSleepWithNotice`).
The magenta fade-out is anchored to that same transition — the LED is
told to start the fade immediately before `notifyStatus(...)` so the
visual and the BLE notice overlap in the same pre-sleep window, per
feature.md §2.

No new BLE callback registration; the LED hooks live in `main.cpp` side
calls into `rgbLed`, not in the BLE stack.

### 4.3 The `RgbLed` module API

`esp32-s3/lib/RgbLed/RgbLed.h`:

```cpp
#ifndef RGB_LED_H
#define RGB_LED_H

#include <cstdint>

namespace rgbLed {

// Lifecycle visual the LED is currently painting. `Off` also covers the
// deep-sleep window: all channels at duty 0, `tick()` is a no-op.
enum class State : uint8_t {
    Off,             // all channels off (deep sleep, idle before advertising)
    BootFlash,       // blocking white power-on flash (setup only)
    SelfTestFail,    // blocking red blink (setup only, then halt)
    BleAdvertising,  // non-blocking blue blink, pumped by loop()
    BleConnected,    // solid blue
    CommandFlash,    // 100 ms white flash, non-blocking, auto-reverts
    SleepFade,       // blocking magenta fade-out (pre-sleep path)
};

// Initialize the three LEDC channels and set the LED off. Called once
// from setup() before any other init that might log or run hardware.
// Logs a WARNING and disables the LED (subsequent calls are no-ops) if
// any `ledcAttachChannel` fails — the LED must never block boot.
void init();

// Direct brightness setter (0..255 per channel). Honors common-anode
// vs common-cathode via the RGB_LED_COMMON_ANODE build flag. Safe to
// call before init() (becomes a no-op until init succeeds).
void setRGB(uint8_t r, uint8_t g, uint8_t b);

// Advance non-blocking animations. Call once per loop() iteration.
// Drives BleAdvertising blink + CommandFlash auto-revert. Returns
// immediately if the LED is not initialized.
void tick();

// State setters. set() is the generic transition entry; the named ones
// are convenience wrappers that also latch a timestamp so tick() can
// drive the animation. broadcastFail() runs the blocking red blink and
// is intended for the setup()-only self-test failure path.
void set(State next);

// Convenience: single ~100 ms white flash on a Command write.
// Internally sets State::CommandFlash + latches now; tick() ends it.
void flashCommand();

// Convenience: solid blue (BLE connected) without going through set().
void onBleConnected();
void onBleDisconnected();   // back to BleAdvertising if advertising still up
void onBleAdvertisingStart();
void onBleAdvertisingStop();

// Pre-sleep: blocking magenta fade-out to off. Intended to run in the
// shutdown path (loop() never pumps during this). Internally takes
// ~255 ms total (51 steps × 5 ms).
void fadeToSleep();

// Test seam: returns the current State. Used by the Unity blinker test.
State stateForTest();

}  // namespace rgbLed

#endif
```

Implementation sketch (`RgbLed.cpp`), Google-style, `enum class` for
state, `static` storage inside the TU, no heap, no ISR, no dynamic
allocation anywhere (cyclic `tick()` only reads `millis()`):

```cpp
#include "RgbLed.h"
#include "Config.h"
#include "Logger.h"
#include <Arduino.h>

namespace rgbLed {
namespace {
#if defined(RGB_LED_COMMON_ANODE)
constexpr bool kCommonAnode = true;
#else
constexpr bool kCommonAnode = false;
#endif

constexpr char TAG[] = "RGB";
constexpr uint16_t kDutyMax = cfg::RGB_DUTY_MAX;

// Non-blocking cadence constants (feature.md §2 "non-blocking").
constexpr uint32_t kCmdFlashMs        = 100;   // single white flash
constexpr uint32_t kAdvBlinkOnMs      = 400;  // advertising blue blink on
constexpr uint32_t kAdvBlinkOffMs     = 400;  // ... and off (50% duty cycle)
constexpr uint32_t kBootFlashMs       = 150;
constexpr uint32_t kSelfTestBlinkMs   = 200;
constexpr int      kSelfTestBlinks    = 3;
constexpr uint32_t kFadeStepMs         = 5;
constexpr int      kFadeStep          = 5;    // 255 / 5 = 51 steps

bool      s_inited     = false;
bool      s_enabled    = false;  // false after a ledcAttachChannel failure
State     s_state      = State::Off;
uint8_t   s_advPhase  = 0;      // 0 = off-half, 1 = on-half
uint32_t  s_stateMs   = 0;      // millis() anchor for the current animation
uint8_t   s_prevR     = 0, s_prevG = 0, s_prevB = 0;

inline uint8_t dutyFor(uint8_t b) {
    return kCommonAnode ? static_cast<uint8_t>(kDutyMax - b) : b;
}

void writeChannels(uint8_t r, uint8_t g, uint8_t b) {
    if (!s_enabled) return;
    ledcWrite(cfg::RgbPins::RGB_R, dutyFor(r));
    ledcWrite(cfg::RgbPins::RGB_G, dutyFor(g));
    ledcWrite(cfg::RgbPins::RGB_B, dutyFor(b));
    s_prevR = r; s_prevG = g; s_prevB = b;
}
}  // namespace

void init() {
    if (s_inited) return;
    auto attach = [](uint8_t pin, uint8_t ch) {
        return ledcAttachChannel(pin, cfg::RGB_PWM_FREQ_HZ,
                                 cfg::RGB_PWM_RES_BITS, ch);
    };
    const bool ok =
        attach(cfg::RgbPins::RGB_R, cfg::CH_RED) &&
        attach(cfg::RgbPins::RGB_G, cfg::CH_GREEN) &&
        attach(cfg::RgbPins::RGB_B, cfg::CH_BLUE);
    if (!ok) {
        LOG_WARNING(TAG, "LED channel init failed (ok=%d); LED disabled", ok);
        s_enabled = false;
        s_inited  = true;  // don't retry every loop()
        return;
    }
    s_enabled = true;
    s_inited  = true;
    setRGB(0, 0, 0);
}
...
}  // namespace rgbLed
```

### 4.4 Blocking vs non-blocking split (feature.md §2 error-handling)

| Visual                                        | Blocking? | Where it runs                  | Rationale |
|-----------------------------------------------|-----------|--------------------------------|-----------|
| Boot white flash                              | yes       | `setup()` before self-test     | No `loop()` exists yet; bounded `delay()` is safe. |
| Self-test red failure blink (×3)              | yes       | `setup()` only, then halt      | feature.md §2 explicitly permits blocking here. |
| Advertising blue blink                        | **no**    | `loop()` pumps `tick()`       | Must not block BLE/HTTP/button/capture. |
| Solid blue (connected)                        | n/a       | transition only                | Constant duty, nothing to animate. |
| Command-write white flash (~100 ms)          | **no**    | `loop()` pumps `tick()`        | Feature.md pins the 100 ms target and the non-blocking requirement. |
| Magenta fade-out → off                        | yes       | pre-sleep path, `loop()` exits | Same window as `GOING_TO_SLEEP` notify; `loop()` is not pumping past this point. |
| Deep sleep (off)                              | n/a       | power-down                     | Duty 0, no GPIO drive. |

This split is the literal "blocking in setup / halt / pre-sleep, non-blocking in `loop()`"
pattern feature.md §2 authorises. The non-blocking blinker is a plain
two-phase `millis()` machine:

```cpp
void tick() {
    if (!s_enabled) return;
    const uint32_t now = millis();
    switch (s_state) {
    case State::BleAdvertising: {
        const uint32_t phaseLen = s_advPhase ? kAdvBlinkOnMs : kAdvBlinkOffMs;
        if (now - s_stateMs >= phaseLen) {
            s_advPhase ^= 1;
            s_stateMs  = now;
            writeChannels(0, 0, s_advPhase ? kDutyMax : 0);  // blue blink
        }
        break;
    }
    case State::CommandFlash:
        if (now - s_stateMs >= kCmdFlashMs) {
            // auto-revert: solid blue if connected, else advertising blink
            set(State::BleConnected);   // caller flips to Advertising if needed
        }
        break;
    default:
        break;   // Off / Connected / BootFlash / SelfTestFail / SleepFade
                 // are not animated by tick()
    }
}
```

The "auto-revert" target is latched when `flashCommand()` is called: it
remembers whether the LED was `BleConnected` or `BleAdvertising` before
the flash, then restores that state when `tick()` ends the flash.

### 4.5 Hook points in `main.cpp`

All hooks are single-line `rgbLed::*()` calls; no control-flow change
to existing logic. Listed by `main.cpp` line number in the current tree:

1. **Boot flash + init** — `setup()`, very first thing after the
   `#if !WOKWI` wake-classification block (so it runs even before
   `initLogger()` to satisfy AC "no other init output required from the
   LED"). Order:

   ```cpp
   // top of setup(), before initLogger()
   rgbLed::init();
   rgbLed::set(rgbLed::State::BootFlash);   // blocking 150 ms white flash
   ```

   `BootFlash` runs the blocking `setRGB(255,255,255)` + `delay(150)`
   inline in `set()`, so by the time `initLogger()` runs the flash is
   already over.

2. **Self-test pass → advertising blink** — after `camera::init()`
   succeeds and `bleConnectivity::startAdvertising()` returns
   (`main.cpp:333-338`). camera::init() return value already gates a
   `LOG_ERROR` at `:336`; additionally inspect `storage::initStorage()`
   is not part of setup() (it runs later in `capturePhoto`). The LED's
   self-test therefore checks the result of `camera::init()` *only* and
   defers SD verdict to the first `capturePhoto()` call (the existing
   `LOG_ERROR(TAG_STRG, "SD init failed")` at `:241` is the acquisition
   point; no new SD probe is added). After the camera init verdict:

   ```cpp
   if (camera::init()) {
       rgbLed::onBleAdvertisingStart();   // → BleAdvertising blink
   } else {
       rgbLed::set(rgbLed::State::SelfTestFail);  // blocking red ×3, then valid halt
       // Existing main.cpp logs the failure; the LED module does NOT gate halt.
       // halt is owned by the boot path: see feature.md §2 error-handling and
       // §4.6 below.
   }
   ```

   `_FOR_TEST`: a build flag `RGB_LED_FORCE_SELFTEST_FAIL` lets a Wokwi
   E2E test inject a camera failure (see §6).

3. **BLE advertising start** — wrap the existing
   `bleConnectivity::startAdvertising()` at `main.cpp:333` and at
   `main.cpp:428` (long-press path) with
   `rgbLed::onBleAdvertisingStart()`. The `RgbLed` already tracks its
   own state; this is idempotent.

4. **BLE advertising stop** — `bleConnectivity::stopAdvertising()` runs
   only inside `shutdownRadiosAndDeepSleep()` (`main.cpp:464`). The LED
   at that point is mid-fade-out; no separate `stop` call needed.

5. **BLE connect / disconnect** — `bleConnectivity` exposes no connect
   callback to `main.cpp` today. Two options:
   - (a) Add `bleConnectivity::setOnConnectCallback(...)` / `setOnDisconnectCallback(...)`
     mirroring the existing `setCommandCallback` pattern (`BleConnectivity.h:25-33`)
     and route to `rgbLed::onBleConnected()` / `onBleDisconnected()`.
   - (b) Reuse the existing NimBLE `ServerCallbacks::onConnect` /
     `onDisconnect` already present in `BleConnectivity.cpp` and emit the
     `rgbLed::*()` calls directly from inside those callbacks.
   Choice (b) keeps the surface smaller and matches the existing
   `notifyConnected("STA")` / `LINK_READY` emit pattern in those
   callbacks. `implement-feature` should pick (b); if it requires
   reaching across the namespace boundary uncomfortably, switch to (a).
   This is a §3 design decision, not a `feature.md` ambiguity.

6. **Command write** — `handleBleCommand` entry at `main.cpp:74`, before
   the `parse()` call, add:

   ```cpp
   void handleBleCommand(const String& command) {
       rgbLed::flashCommand();   // single ~100 ms white flash, non-blocking
       // ... existing code unchanged ...
   }
   ```

   This satisfies "any app→device Command write → white flash" exactly;
   `PING` is also a Command write and short-circuits inside
   `BleConnectivity::onWrite` without entering `handleBleCommand`, so
   `flashCommand()` is *also* hooked at the `onWrite` entry in
   `BleConnectivity.cpp` (one line, before the PING short-circuit) to
   cover PING. This is the only `BleConnectivity.cpp` change beyond
   (b) above.

7. **`capturePhoto()`** — `main.cpp:239`. Per feature.md §2, a photo
   capture triggered by the shutter button does **not** itself emit a
   white flash — only Command writes do. `capturePhoto()` is invoked
   from `handleButtonWhileAwake()` (`main.cpp:438`) on a short press,
   which is not a BLE Command write; the LED is left in
   `BleAdvertising`/`BleConnected` accordingly. If, during
   implementation, the team decides a camera-capture visual is wanted,
   that is a feature.md change, not a spec liberty — append an `issue:`
   line to `negotiation.log` per the implement-feature workflow.

8. **`enterDeepSleepWithNotice()`** — `main.cpp:476`, before
   `notifyStatus(GOING_TO_SLEEP)`:

   ```cpp
   static void enterDeepSleepWithNotice() {
       rgbLed::fadeToSleep();   // blocking magenta fade, ~255 ms
       LOG_INFO(TAG_SYS, "Emitting GOING_TO_SLEEP before deep sleep");
       bleConnectivity::notifyStatus(cfg::BLE_PAYLOAD_GOING_TO_SLEEP);
       delay(cfg::SLEEP_NOTIFY_FLUSH_MS);
       shutdownRadiosAndDeepSleep();
   }
   ```

   The fade runs first so the visual and the BLE notice overlap.

9. **`shutdownRadiosAndDeepSleep()`** (TRANSFER_COMPLETE path,
   `main.cpp:460`) — does NOT emit `GOING_TO_SLEEP` (contract) but the
   LED still must go off. Add `rgbLed::setRGB(0,0,0)` immediately after
   `NimBLEDevice::deinit(true)` so all channels are dark entering sleep.
   No fade on this path (feature.md §2 anchors the magenta fade only to
   the `GOING_TO_SLEEP` window); the dark transition is instant.

10. **Long-press window-elapsed path** (`main.cpp:517-526`) — same as
    TRANSFER_COMPLETE: instant dark, no fade, no notice. Add
    `rgbLed::setRGB(0,0,0)` before `shutdownRadiosAndDeepSleep()`.

11. **`simulateDeepSleep()`** (Wokwi path, `main.cpp:266-277`) — call
    `rgbLed::fadeToSleep()` at the top so the sim shows the fade too,
    then the existing `LOG_INFO("Entering deep sleep")` /
    `Serial.flush()` / button-wait runs. After the wait loop exits
    (button pressed again) the diverged `while(true)` loop in `setup()`
    (`main.cpp:348-353`) calls `capturePhoto()` — the pre-capture state
    is reinstated by `rgbLed::onBleAdvertisingStart()` since the sim
    doesn't model a real central.

### 4.6 Halt ownership

feature.md §2 explicitly states the LED module does **not** gate halt —
halt is owned by the boot path. The implementation honors this:
`rgbLed::set(State::SelfTestFail)` runs the blocking red blink (≥3
cycles) and returns. The caller in `setup()` then decides whether to
halt (e.g. `while (true) { delay(100); }` after logging) or continue
with degraded service. Recommended halt posture: after `camera::init()`
returns `false` AND red blink completes, log `LOG_ERROR(TAG_CAM, ...)` +
`while (true) { delay(100); }` so the device halts cleanly without
spinning `loop()`. This is owned in `main.cpp`, not in `RgbLed`.

### 4.7 Data & memory footprint

- Static state inside `RgbLed.cpp`: `s_inited` (1 B), `s_enabled` (1 B),
  `s_state` (1 B enum), `s_advPhase` (1 B), `s_stateMs` (4 B),
  `s_prevR/G/B` (3 B), `kCommonAnode` (1 B). **~12 B RAM**, all static
  inside the namespace `anon`.
- No heap, no `new`, no `std::vector`, no ISR, no FreeRTOS task.
- New `cfg::` flash constants: ~30 B of `constexpr` (enum value +
  `uint32_t`s + `uint8_t`s).
- Total new RAM ~12 B, new flash < 1 KB of code + ~30 B of constant.
  **Far under the 512 KB per-feature budget.**

### 4.8 Wokwi diagram and build-flag strategy

`esp32-s3/diagram.json` additions (one RGB LED part, three GPIO wires +
COM tie):

```json
{
  "type": "wokwi-rgb-led",
  "id": "rgb1",
  "attrs": { "common": "anode" }
}
```

Connections appended to `diagram.json:connections`:

```
["rgb1:R",   "esp:48", "red"],
["rgb1:G",   "esp:47", "green"],
["rgb1:B",   "esp:21", "blue"],
["rgb1:COM", "esp:3V3.1", "red"]
```

`common` is `"anode"` to match Wokwi's default and the
`-DRGB_LED_COMMON_ANODE` flag added to `env:wokwi` in `platformio.ini`.
The real-hardware envs (`realhw`, `realhw_ov3660`) leave the flag
undefined, assuming a discrete common-cathode LED wired to 47/48/21;
a one-line platformio.ini comment documents how to flip it.

Wokwi emulates the Arduino-ESP32 v3 LEDC calls (`ledcAttachChannel` /
`ledcWrite`) and the LED part receives the duty values and renders the
color, so no `RgbLed` stubbing is needed under `WOKWI_SIMULATION`. The
existing Wokwi-diverged `setup()` block at `main.cpp:342-353` still
runs; the LED's `BootFlash`, `SelfTestFail` (forced via
`RGB_LED_FORCE_SELFTEST_FAIL`), `SleepFade`, and `Off` states are all
exercised — the only state the sim cannot model is `BleConnected`
(no BLE central in sim) and the PING/Command-write flash (no central
writing), which are covered by the bleak-only witnesses in §6 instead.

### 4.9 Defensive-programming / guardrail checklist

- ✓ No ISR (`attachInterrupt`) introduced — all timing is `millis()` +
  `delay()` in non-ISRs.
- ✓ No blocking call inside the BLE write callbacks beyond a single
  `rgbLed::flashCommand()` setter (latches a timestamp + sets duty —
  no `delay()`).
- ✓ `enum class State` (not raw int).
- ✓ `ledcAttachChannel` return value checked; on failure the LED is
  disabled and boot continues (feature.md §2 "LED does not become a
  boot blocker").
- ✓ RAII not needed (no resources owned); no `new`/`delete`.
- ✓ `static` storage inside the `RgbLed.cpp` anonymous namespace — no
  global in headers.
- ✓ `Serial.flush()` already runs inside `enterDeepSleep()` before
  `esp_deep_sleep_start()` (`main.cpp:284`), so the pre-sleep log
  lines including the LED's `fadeToSleep` log reach the host.
- ✓ No RTC/fast-RTC memory retained across deep sleep for the LED — it
  cold-init every wake (the device already cold-inits the whole
  setup() path).

## 5. Commit Plan

Ordered, atomic Conventional Commit subjects (≤ 50 chars), each leaves
the tree buildable. `implement-feature` produces these in order:

1. `feat(config): add RGB LED pin + PWM constants`
   — Adds `cfg::RgbPins`, `cfg::RgbLedcChannels`
   (CH_RED=4 / CH_GREEN=5 / CH_BLUE=6), `cfg::RGB_PWM_FREQ_HZ`,
   `cfg::RGB_PWM_RES_BITS`, `cfg::RGB_DUTY_MAX` to `Config.h`. No
   consumer yet; standalone constants only.

2. `feat(led): add RgbLed module with LEDC driver`
   — Adds `esp32-s3/lib/RgbLed/RgbLed.{h,cpp}` implementing `init`,
   `setRGB`, `set(State)`, `tick`, `flashCommand`, `fadeToSleep`, and the
   BLE convenience setters; the boot/failed/fade paths use blocking
   `delay()`, the advertising blink + command flash use `millis()`.
   Includes the polarity `RGB_LED_COMMON_ANODE` build-flag flip. Adds
   the Unity host test for the `tick()` blinker state machine (duties
   stubbed). No wiring into `main.cpp` yet.

3. `feat(led): hook RGB LED into main lifecycle`
   — Wires `rgbLed::init()` + `BootFlash` at the top of `setup()`, the
   self-test pass/fail verdicts after `camera::init()`, the
   advertising start hooks at `:333` / `:428`, the connect/disconnect
   hooks via the NimBLE `ServerCallbacks` in `BleConnectivity.cpp`, the
   Command-write flash at `handleBleCommand` entry + `BleConnectivity::onWrite`
   entry, and the magenta fade in `enterDeepSleepWithNotice` /
   `simulateDeepSleep` plus instant dark on
   `shutdownRadiosAndDeepSleep` and the long-press window-elapsed path.

4. `feat(wokwi): add RGB LED to sim diagram + flag`
   — Adds the `wokwi-rgb-led` part and three GPIO wires to
   `diagram.json`, and adds `-DRGB_LED_COMMON_ANODE` to the `env:wokwi`
   `build_flags` in `platformio.ini`.

5. `test(e2e): cover RGB LED lifecycle visuals`
   — Adds the Wokwi serial-asserted E2E tests under
   `tests/e2e/01_system_ready/` (boot flash, self-test pass →
   advertising blink, self-test fail → red blink) and
   `tests/e2e/02_nominal_capture/` (command-write flash, deep-sleep
   fade), and the bleak-only witnesses under
   `tests/e2e/03_robustness_and_limits/` for the BLE advertising →
   connected transition and the connected-state flash on real hardware.
   Brief test of the disabled-LED-no-boot-block robustness path.

After all five commits: `./test.sh all` (firmware build + lint) and
`./test.sh e2e` (Wokwi serial tests + bleak witnesses, marked
`pytest.mark.bleak` so `./test.sh e2e simulate` skips the bleak-only
ones). Results are documented in
`features/2026-07-27-2325-8efb87e0-rgb-status-led/negotiation.log` as
`tested:` / `e2e_tested:` lines (implementation-phase only — not
created in this review step).

## 6. E2E Test Plan

Tests live under `esp32-s3/tests/e2e/` and are organized by user
journey per the workflow in `esp32-s3/AGENTS.md:81-93`. Wokwi tests run
in `./test.sh e2e simulate`; bleak-only tests are tagged
`pytest.mark.bleak` and run only in `./test.sh e2e real` (or `both`).

The LED has no over-the-air surface, so the witnesses assert against
**serial log lines emitted by `RgbLed` / `main.cpp`** plus the Wokwi
diagram state where feasible. Every state transition logs a single
`LOG_INFO(TAG_RGB, ...)` line the test matches:

| State transition                               | Serial log line                          |
|------------------------------------------------|------------------------------------------|
| `init()` success                               | `rgb: init ok (ch r=%u g=%u b=%u)`        |
| Boot flash start                               | `rgb: boot flash`                         |
| Boot flash end                                 | `rgb: self-test verdict (ok=%d)`          |
| Self-test fail blink                           | `rgb: self-test FAIL, blinking red x N`   |
| Advertising start                              | `rgb: BLE advertising blink`              |
| BLE connected                                  | `rgb: BLE connected (solid blue)`         |
| Command write flash                            | `rgb: command flash`                       |
| Sleep fade                                     | `rgb: magenta fade-out`                   |
| `init()` failure                               | `rgb: channel init failed; LED disabled` |

### 01_system_ready/

#### `01_system_ready/test_boot_flash.py`
- **User story**: On `setup()` the LED emits the brief white
  power-on flash before anything else init-touches it.
- **Steps**: boot Wokwi → `wait-serial "rgb: boot flash"`
  (timeout 5 s) → `wait-serial "rgb: self-test verdict"` (timeout 5 s).
- **Assertions**: both log lines present in order; the boot flash
  precedes the self-test-verdict line.

#### `01_system_ready/test_self_test_pass_to_advertising.py`
- **User story**: self-test passes (camera init OK) and the LED
  transitions to the BLE advertising blue blink.
- **Steps**: boot Wokwi → wait for `rgb: self-test verdict (ok=1)`
  → `wait-serial "rgb: BLE advertising blink"`.
- **Assertions**: `ok=1` verdict then advertising-blink line; no
  `rgb: self-test FAIL` line.

#### `01_system_ready/test_self_test_fail_red_blink.py`
- **User story**: when the camera self-test fails, the LED blinks red
  three times then halts.
- **Steps**: build Wokwi with `-DRGB_LED_FORCE_SELFTEST_FAIL=1` (env:
  `env:wokwi_selftest_fail`, defined inline in the test via a PlatformIO
  extra-env, OR a CI matrix entry) → wait for
  `rgb: self-test FAIL, blinking red x 3` → assert no further
  `rgb: BLE advertising blink` line within 2 s.
- **Assertions**: red-fail line present; no advertising-blink line;
  no `Guru Meditation Error`.

### 02_nominal_capture/

#### `02_nominal_capture/test_command_write_white_flash.py`
- **User story**: any Command write produces a single white LED flash.
- **Steps** (bleak path): `BleakClient(real_ble_device)` →
  `start_notify(CHAR_STATUS)` → wait for `LINK_READY` → write `PING`
  to `CHAR_COMMAND` → assert `rgb: command flash` line in serial
  within 1 s → assert the LED was solid blue then briefly white then
  solid blue again (via serial log transitions).
- **Assertions**: `rgb: command flash` exactly once per write;
  `rgb: BLE connected (solid blue)` appears both before and after the
  flash line within 200 ms.

#### `02_nominal_capture/test_deep_sleep_magenta_fade.py`
- **User story**: when the device goes to deep sleep via the idle
  timeout or `SLEEP` command, the LED plays the magenta fade-out
  before sleeping.
- **Steps** (Wokwi, simulating the sleep path): wait for
  `Setup complete`-equivalent → trigger sleep via the sim's
  `simulateDeepSleep()` button-wait loop (button press to enter sleep
  window) → wait for `rgb: magenta fade-out` → assert `Entering deep
  sleep` follows.
- **Assertions**: `rgb: magenta fade-out` precedes `Entering deep
  sleep`; no `rgb: command flash` during the fade window.

### 03_robustness_and_limits/

#### `03_robustness_and_limits/test_led_init_failure_no_boot_block.py`
- **User story**: if a LEDC channel fails to attach, the LED is
  disabled and the device continues to boot normally — the LED is
  never a boot blocker.
- **Steps**: build with `-DRGB_LED_FORCE_INIT_FAIL=1` (test seam that
  makes `ledcAttachChannel` report failure for one channel) → assert
  `rgb: channel init failed; LED disabled` appears → assert
  `Setup complete` (or equivalent) still reachable and the device
  proceeds to BLE advertising state (logged via existing
  `bleConnectivity` logs).
- **Assertions**: fail-line present; device still boots; no panic.

#### `03_robustness_and_limits/test_advertising_to_connected_transition.py`
- **User story**: the LED transitions from the blue advertising blink
  to solid blue when a central connects, and back to blinking when it
  disconnects.
- **Steps** (bleak): `BleakClient` connect → wait for
  `rgb: BLE connected (solid blue)` → `client.disconnect()` → wait
  for `rgb: BLE advertising blink` within 5 s.
- **Assertions**: both transitions observed in serial log; no
  `rgb: command flash` unless a Command is explicitly written.

#### `03_robustness_and_limits/test_led_off_in_deep_sleep.py`
- **User story**: during deep sleep all LED channels are off.
- **Steps** (bleak or Wokwi post-sleep): trigger sleep → assert
  `rgb: magenta fade-out` → then no `rgb:` log activity for 3 s (LED
  silent in sleep) → wake via button → assert `rgb: boot flash` on
  the next `setup()`.
- **Assertions**: fade-out then silence; no spurious `rgb:` lines
  during sleep; boot flash on wake.

After implementation: `./test.sh e2e` and record results in
`negotiation.log` as `e2e_tested:` lines.

## 7. Examples

The following references under `esp32-s3/examples/` (catalogued in
`esp32-s3/AGENTS.md:101-145`) informed the hardware-constraint analysis
for this feature:

### `Esp32-CamWebsocket` (`esp32-s3/AGENTS.md:104-132`)
- **Path**: `esp32-s3/examples/Esp32-CamWebsocket/`.
- **Relevance**: documents the full camera-bus GPIO assignment matrix
  that this spec had to validate against (XCLK=15, SCCB SDA=4 / SCL=5,
  Y2–Y9 = {11,9,8,10,12,18,17,16}, VSYNC=6, HREF=7, PCLK=13). The
  decision to put the RGB LED on GPIO 48 / 47 / 21 was driven by
  avoiding exactly this matrix. The example also shows the
  `config.ledc_channel` / `config.ledc_timer` usage that this spec
  calls out as the LEDC-channel-zero hazard (§1 / §3.3) — the project's
  `CameraReal.cpp:54-55` mirrors this example, so the LEDC channel
  reassignment to 4 / 5 / 6 is the same conclusion the example would
  force.

### `Esp32-CamWebsocket` again (camera section, `AGENTS.md:124-131`)
- **Relevance**: the "Fixed GPIO assignments" constraint is the
  reason this spec audited *every* camera pin before approving
  GPIO 48 / 47 / 21. Confirmed no collision; the LED pins live in
  the empty peripheral space left after the camera, SD_MMC, and
  button.

### `ESP32-S3_work/deep_sleep_test.ino`
- **Path**: `esp32-s3/examples/ESP32-S3_work/deep_sleep_test.ino`.
- **Relevance**: the project's own deep-sleep + wake example. Confirms
  `esp_deep_sleep_start()` is the idiomatic teardown this feature
  hooks to fade the LED out before the existing `enterDeepSleep()` /
  `simulateDeepSleep()` calls. The example does not model an LED;
  this spec's `fadeToSleep()` is the project's first LED-in-sleep
  path and is intentionally kept OFF during sleep (duty 0) to match
  the example's low-power posture.

### BLE placeholder (`esp32-s3/AGENTS.md:140-144`)
- **Relevance (negative)**: confirms the project has no pre-existing
  BLE+LED example; the authoritative BLE peripheral code is
  `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp` whose
  `ServerCallbacks::onConnect` / `onDisconnect` (mirrored in
  `BleConnectivity.cpp` per the heartbeat feature spec) are the
  connect/disconnect hook points this spec wires into. The
  placeholder's "Memory limits for BLE stack and advertising data"
  guidance is honored by keeping new per-session state at ~12 B and
  adding zero new advertising payloads / characteristics.

### I2S placeholder (`esp32-s3/AGENTS.md:133-139`)
- **Relevance (negative)**: confirms there is no DMA / ISR-heavy
  subsystem in play. The LED path remains poll- + `millis()`-based,
  matching the existing `loop()` discipline; no `attachInterrupt()`
  anywhere in the new code (consistent with `esp32-s3/AGENTS.md` and
  the heartbeat feature's no-ISR constraint).

## 8. Risks & Mitigations

- **Risk: the LEDC channel 0 collision with the camera XCLK timer is
  missed and the device boots with a broken camera.**
  - **Mitigation**: this spec explicitly reassigns the LED channels
    to 4 / 5 / 6 (§1 / §3.3); the camera keeps its `LEDC_CHANNEL_0` /
    `LEDC_TIMER_0` at 20 MHz untouched. The Unity host test
    `test_rgb_led.cpp` asserts the configured channel constants are
    exactly `CH_RED=4 / CH_GREEN=5 / CH_BLUE=6`, so a regression is
    caught at compile-test time. Reviewer gate: grep the diff for any
    literal `0`, `1`, `2` passed to `ledcAttachChannel` as a channel.

- **Risk: an LED channel fails to attach (e.g. GPIO 21 already in
  use somewhere I missed) and the LED silently never lights.**
  - **Mitigation**: `RgbLed::init()` checks every `ledcAttachChannel`
    return value and on any failure logs a `WARNING` and sets
    `s_enabled = false`; all subsequent `setRGB` / `tick` calls become
    no-ops. Boot is never blocked (feature.md §2). The
    `test_led_init_failure_no_boot_block.py` E2E test exercises this
    via the `RGB_LED_FORCE_INIT_FAIL` test seam.

- **Risk: a `delay()`-based animation leaks into `loop()` and stalls
  BLE/HTTP/shutter.**
  - **Mitigation**: the blocking/non-blocking split (§4.4) is enforced
    by where each state lives: `BootFlash` / `SelfTestFail` / `SleepFade`
    are only ever entered from `setup()` or the pre-sleep/halt path,
    never from `loop()`-pumped states. The `tick()` function never
    calls `delay()`. Code review gate: grep `RgbLed.cpp` for `delay(`
    and verify each call site is inside `BootFlash` / `SelfTestFail` /
    `SleepFade` only. Lint: clang-tidy can flag `delay()` in functions
    reachable from `tick()` (none should remain).

- **Risk: app captures a photo expecting a white flash and reports a
  missing-visual bug.**
  - **Mitigation**: feature.md §2 is explicit — only Command writes
    flash; a shutter-button photo capture is not a Command write and
    does not flash. The implementation refrains from calling
    `flashCommand()` from `capturePhoto()`. If, during
    implementation, that is judged a UX defect, `implement-feature`
    appends an `issue:` to `negotiation.log` per the workflow rather
    than silently adding the flash.

- **Risk: the magenta fade runs during the `GOING_TO_SLEEP` flush
  window and pushes the total pre-sleep time over the 200 ms budget.**
  - **Mitigation**: the fade (~255 ms) runs *before*
  `notifyStatus(GOING_TO_SLEEP)` (§4.5 step 8), not after. The 200 ms
  `SLEEP_NOTIFY_FLUSH_MS` window then runs in parallel with the tail
  of the fade duty already at 0; the total pre-sleep overhead is
  ~255 ms fade + 200 ms flush ≈ 455 ms, all in the shutdown path
  where `loop()` has nothing else to pump. Acceptable per feature.md
  §2 (which authorises blocking in the pre-sleep path).

- **Risk: Wokwi's `wokwi-rgb-led` part emulates LEDC differently
  from real hardware and the sim shows green where real shows red
  (polarity bug).**
  - **Mitigation**: the `RGB_LED_COMMON_ANODE` build flag matches
    Wokwi's default part attribute; the `realhw` env leaves it
    undefined and toggles it as a one-line change if a wiring audit
    shows the physical LED is common-anode. The Wokwi E2E tests
    assert on serial log lines (not colors), so a polarity mismatch
    is a wiring fix, not a test failure.

- **Risk: build / lint regression from the new files.**
  - **Mitigation**: `clang-format -i` on the new files, then
    `clang-format --dry-run --Werror`; `pio run` for the firmware
    build across the three envs (`wokwi`, `realhw`, `realhw_ov3660`);
    `./build.sh` for the native Unity suites; `./test.sh all` for the
    full CI gate (firmware + lint, fail on HIGH defects). All must
    pass before implementation is marked complete.