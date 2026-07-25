---
spec: esp32
id: 2026-07-20-0005-c206a6b0-ble-long-press-advertising
title: Long-press photo button opens time-boxed BLE advertising window
status: agreed
objection_count: 0
created: 2026-07-20
---

# ESP32 Review

## 1. Verdict

**Feasible — no objections.** The long-press threshold (2 s) and the 2-minute
advertising window are coarse, multi-millisecond timings that are well within
the existing poll + `delay(10)` loop discipline already used for button handling
(`esp32-s3/src/main.cpp:106-115`, `:253-275`). No ISR is required and none may
be introduced — the BLE/Wi-Fi stack is not ISR-safe (see §8). The button GPIO
(`cfg::ButtonPins::BUTTON = 0`, `esp32-s3/include/Config.h:21-23`) is RTC-capable
and already on the EXT1 wake source (`esp32-s3/lib/DeepSleep/DeepSleep.h:16`), so
the long-press wake reuses the same wake path as the short-press wake; the
differentiation happens entirely in `setup()` after `esp_sleep_get_wakeup_cause()`
(`main.cpp:231-238`). The on-wire contract is unchanged: the existing Command
(`a1b2c3d4-1234-5678-9abc-def012345679`, write) and Status
(`…34567a`, notify) characteristics on the Baby Control service
(`…345678`) continue to carry the today's payloads — confirmed against
`/contracts/ble/gatt-profile.yaml:13-24`. Per-session state added is ~16 B
(one `enum class ConnectivityMode` + three `uint32_t` counters); RAM footprint
is negligible vs the 512 KB feature budget. No new credentials, no new payloads,
no new GPIO, no greater than 100 mA continuous draw. The PING/PONG short-circuit
at `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp:17-37` already isolates
heartbeats from `handleBleCommand()`, so activity promotion falls out for free
once `handleBleCommand()` is the promotion hook.

## 2. Active Objections

_None._ The plan was negotiated with the human before this spec was authored;
the thresholds and three wake regimes are agreed decisions, not open items.
Genuine feasibility blockers would be listed here per the template format
(`Field / Issue / Proposal / Location / Status: open`).

## 3. Resolved Objections

_None raised during this review._ The following decisions from the negotiated
plan are recorded for traceability (not objections):

- **Threshold = 2 s** (replaces the prior 3 s wording). Lives in
  `cfg::BUTTON_LONG_PRESS_MS` (`esp32-s3/include/Config.h`).
- **2-minute advertising window measured from the 2 s threshold-crossing
  instant**, not from button release. Implemented by capturing
  `modeStartMs = millis() - cfg::BUTTON_LONG_PRESS_MS` at promotion time so a
  4 s hold still yields exactly 120 s of window.
- **Activity promotion on any non-PING/non-PONG command** that reaches
  `handleBleCommand()` — PING never reaches it (`BleConnectivity.cpp:22-29`), so
  no special-casing is needed in firmware.
- **No Wokwi-sim long-press behavior in Phase 1** — the diverged Wokwi branch
  at `main.cpp:221-229` is gated behind `#if !WOKWI_SIMULATION` for the new
  code; existing Wokwi single-press behavior is preserved.

## 3. Hardware Constraints

- **Pin assignment — button.** `cfg::ButtonPins::BUTTON = 0` (GPIO 0 / BOOT),
  `esp32-s3/include/Config.h:21-23`. GPIO 0 is RTC-capable, supports EXT1 wake,
  and is off the camera bus (the comment in `Config.h:19-20` notes GPIO 4 was
  abandoned because it collided with the camera's SCCB SDA line). No new GPIO
  is assigned by this feature; the long-press path reuses the same physical
  button.
- **Pre-existing diagram wiring bug.** `esp32-s3/diagram.json:36` and
  `esp32-s3/tests/e2e/diagram_no_sd.json:25` wire `btn1:2.l` to `esp:4`, but
  firmware reads GPIO 0. Every Wokwi button test is therefore silently a
  no-op until this is fixed. The fix (`esp:4` → `esp:0`) is commit 1 of the
  Commit Plan and **must land before** any feature commit; otherwise the new
  E2E tests are also no-ops.
- **Memory.** New per-session state:
  - `static ConnectivityMode s_connectivityMode` (`enum class`, 1 B),
  - `static uint32_t s_modeStartMs` (4 B),
  - `static uint32_t s_advertisingWindowMs` (4 B, copied from `cfg::`).
  Total ~16 B. No heap allocations, no new tasks, no new stacks. Far under
  the 512 KB per-feature budget.
- **Power.** The long-press window holds the device in active mode for up to
  2 minutes instead of going to sleep. This is a one-shot, user-triggered
  extension; continuous draw does not exceed the existing connectivity-mode
  run state, and there is no >100 mA commitment. Sleep entry uses the existing
  `configureExt1Wakeup()` (`main.cpp:117-127`) + `enterDeepSleep()`
  (`main.cpp:177-184`) path unchanged.
- **No ISR.** BLE/Wi-Fi stack is not ISR-safe — confirmed by
  `esp32-s3/AGENTS.md` constraints and the existing poll-based design. All
  timing is done with `millis()` and `delay(10)` polls. The new code MUST NOT
  attach a GPIO interrupt.
- **Security.** No new BLE characteristics or payloads. No new credentials
  are introduced by this feature; PROV/START_SOFTAP/HOTSPOT continue to flow
  through the existing `handleBleCommand()` paths (`main.cpp:31-85`) which
  already save credentials via `wifiManager::saveCredentials()`. The 2-minute
  advertising window is no more exposed than the existing always-on advertising
  at `setup()` line 212.

## 4. Implementation Plan

> All technical details excluded from `feature.md` live here. Pin assignments
> are unchanged from today; the only hardware-relevant detail is the pre-existing
> diagram wiring bug fixed in commit 1.

### Files to create or modify

| File | Action | Purpose |
|------|--------|---------|
| `esp32-s3/diagram.json` | modify line 36 | fix `btn1:2.l` `esp:4` → `esp:0` |
| `esp32-s3/tests/e2e/diagram_no_sd.json` | modify line 25 | same fix |
| `esp32-s3/include/Config.h` | add 3 constants | `BUTTON_LONG_PRESS_MS`, `BUTTON_DEBOUNCE_MS`, `BLE_ADVERTISING_WINDOW_MS` |
| `esp32-s3/lib/ButtonPress/ButtonPress.h` | new | host-testable long-press detector API |
| `esp32-s3/lib/ButtonPress/ButtonPress.cpp` | new | implementation (no Arduino deps in the core) |
| `esp32-s3/src/main.cpp` | modify | three-regime `setup()`, mode-aware `loop()`, promotion in `handleBleCommand()` |
| `esp32-s3/tests/unit/test_button_press/test_button_press.cpp` | new | Unity host tests |
| `esp32-s3/tests/e2e/02_nominal_capture/test_short_press_still_captures.py` | new | regression guard |
| `esp32-s3/tests/e2e/02_nominal_capture/test_long_press_opens_ble_window.py` | new | happy path long-press |
| `esp32-s3/tests/e2e/02_nominal_capture/test_ble_command_promotes_mode.py` | new | promotion on non-PING |
| `esp32-s3/tests/e2e/03_robustness_and_limits/test_long_press_bounce.py` | new | bounce robustness |
| `esp32-s3/tests/e2e/03_robustness_and_limits/test_long_press_transfer_complete.py` | new | teardown path |

**Unchanged**: `esp32-s3/lib/BleConnectivity/BleConnectivity.{h,cpp}`,
`esp32-s3/lib/BleConnectivity/BleCommandParser.{h,cpp}`,
`esp32-s3/lib/DeepSleep/*`, `/contracts/ble/gatt-profile.yaml`,
`/contracts/ble/gatt-schema.json`, anything under `ui/`.

### GATT / HTTP surface

No new characteristics or endpoints. The existing
- Command: `a1b2c3d4-1234-5678-9abc-def012345679` (write) —
  `/contracts/ble/gatt-profile.yaml:16-19`
- Status: `a1b2c3d4-1234-5678-9abc-def01234567a` (notify) —
  `/contracts/ble/gatt-profile.yaml:21-23`

continue to be the only Baby Control service characteristics. Advertising is
already started in `setup()` at `main.cpp:212`; the long-press window needs no
new `startAdvertising()` call — it simply changes *how long* the device stays
awake before sleeping.

### New constants in `cfg::` (`esp32-s3/include/Config.h`)

Place these near the existing `IDLE_TIMEOUT_MS = 300000` at `:46`:

```cpp
// Long-press threshold: hold >= this many ms to enter the BLE advertising
// window instead of capturing a photo. Coarse timing; polled, no ISR.
constexpr uint32_t BUTTON_LONG_PRESS_MS = 2000;

// Button debounce sample period used by ButtonPress::poll().
constexpr uint32_t BUTTON_DEBOUNCE_MS = 20;

// Hard cap on the long-press BLE advertising window, measured from the
// 2 s threshold-crossing instant (not from release). After this elapses
// with no app-level activity, the device sleeps.
constexpr uint32_t BLE_ADVERTISING_WINDOW_MS = 120000;
```

### New library: `ButtonPress` (host-testable timing core)

`esp32-s3/lib/ButtonPress/ButtonPress.h`:

```cpp
#ifndef BUTTON_PRESS_H
#define BUTTON_PRESS_H

#include <cstdint>

namespace buttonPress {

// Result of classifying a button hold. `Idle` is the resting state before
// any press; `Short` is a release below the long-press threshold; `Long`
// is a hold that crossed the threshold (reported once and then stays Long
// until reset()).
enum class PressPhase { Idle, Short, Long };

// Begin a measurement from the wake instant. `held` is the current button
// level (LOW == pressed on the INPUT_PULLUP wiring used at main.cpp:107).
void begin(bool held);

// Poll once per loop iteration. `held` is the current raw level (after
// optional debounce). Returns the current phase; transitions Idle->Short
// on first observed release, Idle/Short->Long once the threshold crossing
// has been observed for BUTTON_DEBOUNCE_MS consecutive samples.
PressPhase poll(bool held);

// Reset to Idle. Called after the wake loop has consumed the phase.
void reset();

// Expose the long-press threshold so unit tests can override it.
void setThresholdMsForTest(uint32_t ms);
void setDebounceMsForTest(uint32_t ms);

}  // namespace buttonPress

#endif
```

The implementation in `ButtonPress.cpp` keeps three `static` counters (start
time, last transition time, debounce accumulator — ~12 B total) and uses **no
Arduino API**, so the Unity host test links against it directly (mirroring the
design of `esp32-s3/lib/DeepSleep/` per its header comment at
`esp32-s3/lib/DeepSleep/DeepSleep.h:9-12`). `millis()` is abstracted via a
function-pointer or an injectable `now()` callable so the test can drive
fake time. (Final injection mechanism is an implementation detail; the
constraint is "no Arduino dep in the core, host-linkable".)

### `main.cpp` modifications

#### New `enum class ConnectivityMode` and per-session state (top of file, near `:28-29`)

```cpp
enum class ConnectivityMode {
    ColdBoot,        // not a button wake; existing connectivity behavior
    PhotoWake,       // short-press wake; photo captured, normal connectivity
    LongPressWindow  // long-press wake; 2-min BLE advertising window active
};

static ConnectivityMode s_connectivityMode = ConnectivityMode::ColdBoot;
static uint32_t s_modeStartMs = 0;
```

(The existing `static volatile uint32_t lastActivityMs` at `:29` is reused as
the idle-activity tracker; promotion just rewrites it and switches the
timeout source.)

#### `handleBleCommand()` (`main.cpp:31-85`) — promotion hook

At the very top of `handleBleCommand()`, *before* the existing
`lastActivityMs = millis();` line at `:32`:

```cpp
void handleBleCommand(const String& command) {
    // Activity promotion: any command that reaches us means the app did
    // something app-level (PING is short-circuited inside onWrite at
    // BleConnectivity.cpp:22-29 and never gets here). If we are inside the
    // long-press advertising window, promote to full connectivity mode for
    // the rest of the session.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        s_connectivityMode = ConnectivityMode::PhotoWake;
        LOG_INFO(TAG_SYS, "App activity during advertising window: "
                  "promoting to full connectivity mode (idle timeout %lu ms)",
                  static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
    }
    lastActivityMs = millis();
    // ... existing switch (cmd.type) unchanged ...
}
```

TRANSFER_COMPLETE still falls through to the existing `shutdownRequested = true`
path at `:78`; nothing about the existing teardown at `main.cpp:257-268` changes.

#### `setup()` — three regimes (replaces the unconditional `capturePhoto()` at `:235`)

Inside the `#else` (non-Wokwi) branch at `:230-249`, replace the EXT1-wake block:

```cpp
esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();

if (cause == ESP_SLEEP_WAKEUP_EXT1) {
    LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld",
             static_cast<long>(operationalBootCount));
    // Classify the press. The button was LOW at the wake instant and is
    // polled here (no ISR). begin() seeds the timing reference at "now".
    buttonPress::begin(/*held=*/digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW);
    PressPhase phase;
    while (true) {
        phase = buttonPress::poll(
            digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW);
        if (phase != PressPhase::Idle) break;
        delay(cfg::BUTTON_DEBOUNCE_MS);
    }
    if (phase == PressPhase::Long) {
        s_connectivityMode = ConnectivityMode::LongPressWindow;
        // Window is measured from the 2 s threshold-crossing instant, not
        // from release. Subtract the threshold so a 4 s hold leaves exactly
        // 2 minutes of window, not 1:58.
        s_modeStartMs = millis() - cfg::BUTTON_LONG_PRESS_MS;
        LOG_INFO(TAG_SYS, "Long-press wake: BLE advertising window active "
                 "(%lu ms budget)", static_cast<unsigned long>(
                     cfg::BLE_ADVERTISING_WINDOW_MS));
        // Skip photo capture.
    } else {
        s_connectivityMode = ConnectivityMode::PhotoWake;
        capturePhoto();  // unchanged
    }
    buttonPress::reset();
} else {
    LOG_INFO(TAG_SYS, "[BOOT] cold boot, count=%ld",
             static_cast<long>(operationalBootCount));
    s_connectivityMode = ConnectivityMode::ColdBoot;
}

waitForButtonRelease();  // mandatory on BOTH paths; main.cpp:101-104 comment
```

> **Correction (2026-07-25) — the block above shipped with a defect; do not
> copy it verbatim.** As written it never captures a photo. Two reasons:
>
> 1. It `digitalRead()`s the button before any `pinMode()`. EXT1 arming leaves
>    the pad muxed to the RTC IO peripheral (`configureExt1Wakeup()` keeps
>    `ESP_PD_DOMAIN_RTC_PERIPH` powered, so the mux survives the sleep), and an
>    RTC-muxed pad reads a constant LOW on the digital input path. Every wake
>    therefore looked like an infinite hold and classified as `Long`. The pad
>    must be handed back with `rtc_gpio_deinit()` + `pinMode(INPUT_PULLUP)`
>    before the first read.
> 2. It runs at the *end* of `setup()`, after `initLogger()` (≤2 s),
>    `bleConnectivity::init()`, `wifiManager::autoReconnect()` (≤10 s) and
>    `camera::init()`. A short press is long released by then, so
>    `begin(/*held=*/false)` parks the state machine in `Idle`, `poll()` never
>    leaves `Idle`, and the `while` loop spins forever.
>
> Corrected shape, implemented in `src/main.cpp`: classification moved into
> `classifyWakePress()` called at the **top** of `setup()`, before
> `initLogger()`; the pad is reclaimed first; an already-released button is
> classified `Short`; `s_modeStartMs` is captured at the threshold crossing
> inside that early block; and acting on the classification (`capturePhoto()` /
> window setup) stays deferred to after `camera::init()`.
>
> Note that `tests/e2e/02_nominal_capture/test_short_press_still_captures.py`
> cannot catch this — it runs under Wokwi, where the diverged branch below
> compiles the classifier out entirely.

The Wokwi sim branch at `main.cpp:221-229` is **left diverged**. The new
behavior is gated by being inside the existing `#else`. The diverged Wokwi
`while(true) { simulateDeepSleep(); capturePhoto(); }` loop keeps the old
single-press behavior for Phase 1; a future phase may add a long-press sim
path. Document this gate in the source with a comment above `:221`:

```cpp
// NOTE: long-press advertising window is gated off in Wokwi simulation for
// Phase 1. The diverged loop below still serves single-press capture tests.
```

#### `loop()` (`main.cpp:253-275`) — mode-aware idle timeout

Replace the single idle-timeout check at `:270-274` with a switch on
`s_connectivityMode`:

```cpp
uint32_t activeTimeout;
switch (s_connectivityMode) {
    case ConnectivityMode::LongPressWindow:
        activeTimeout = cfg::BLE_ADVERTISING_WINDOW_MS;
        // The window start was anchored at the 2 s threshold-crossing
        // instant, so we compare against s_modeStartMs (not lastActivityMs).
        if (millis() - s_modeStartMs > activeTimeout) {
            LOG_INFO(TAG_SYS, "BLE advertising window elapsed "
                     "(%lu ms), entering deep sleep",
                     static_cast<unsigned long>(activeTimeout));
            configureExt1Wakeup();
            enterDeepSleep();
        }
        break;
    case ConnectivityMode::PhotoWake:
    case ConnectivityMode::ColdBoot:
    default:
        activeTimeout = cfg::IDLE_TIMEOUT_MS;
        if (millis() - lastActivityMs > activeTimeout) {
            LOG_INFO(TAG_SYS, "Idle timeout reached, entering deep sleep");
            configureExt1Wakeup();
            enterDeepSleep();
        }
        break;
}
```

The `shutdownRequested` teardown block immediately above (`:257-268`) is
**unchanged** and runs identically on all three modes.

### Best-effort sleep during the window

If a non-critical subsystem (camera / mDNS / HTTP / storage) fails during the
long-press window, the failure is already logged by the existing subsystem
calls (e.g., `LOG_ERROR(TAG_CAM, "Camera initialization failed")` at
`main.cpp:215`). The window-close path does not call any subsystem teardown
besides `configureExt1Wakeup()` + `enterDeepSleep()`, so no additional
guardrail code is needed — the device will sleep at window close regardless of
subsystem state. This is the existing "never hang awake" behavior extended to
the new mode. If a future change adds subsystem actions at window close, they
must be wrapped in best-effort try/log/continue blocks.

### Tests

#### Unity host tests (`esp32-s3/tests/unit/test_button_press/test_button_press.cpp`)

Mirror the conventions of
`esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp:1-122`
(`#include <unity.h>`, `setUp`/`tearDown` no-ops, `UNITY_BEGIN()`/`RUN_TEST`
list in `setup()`). Cover:

- `test_short_press_below_threshold` — begin held, advance time 500 ms, release
  → `poll()` returns `Short`.
- `test_long_press_at_threshold` — begin held, advance 1999 ms then 1 ms →
  next `poll()` returns `Long` exactly at 2000 ms.
- `test_long_press_well_past_threshold` — advance 10 s holding → returns
  `Long` at 2000 ms and stays `Long`.
- `test_bounce_does_not_false_short` — alternate held/not-held every 5 ms for
  200 ms total below threshold, then sustain held past threshold → `Long`
  fires exactly once.
- `test_reset_returns_to_idle` — `reset()` clears any in-progress measurement.
- `test_threshold_overridable_for_test` — `setThresholdMsForTest(100)` makes a
  150 ms hold classify as `Long`.

#### Build & test commands

- Build firmware: `pio run` (or `./build.sh`).
- Build tests only: `./build.sh`.
- Full validation after implementation: `./test.sh all` (firmware + lint, fail
  on HIGH defects) and `./test.sh e2e` for the Wokwi scenarios.
- Format: `clang-format -i esp32-s3/lib/ButtonPress/*.cpp esp32-s3/src/main.cpp`
  with the repo's `.clang-format`, then `clang-format --dry-run --Werror` on
  the same set.

## 5. Commit Plan

Ordered, atomic Conventional Commit subjects (≤50 chars) plus one sentence on
contents. Commit 1 is the pre-existing diagram fix and MUST land before any
feature commit so the new E2E tests are not silently no-op.

1. `fix(diagram): wire btn1 to GPIO 0 for firmware/E2E alignment`
   — Fixes the `btn1:2.l` connection from `esp:4` to `esp:0` in
   `esp32-s3/diagram.json:36` and `esp32-s3/tests/e2e/diagram_no_sd.json:25`
   so the Wokwi button actually drives the GPIO the firmware reads
   (`cfg::ButtonPins::BUTTON = 0`, `Config.h:21-23`). Pre-existing bug,
   independent of the feature, but a hard prerequisite for the feature's E2E
   tests.

2. `feat(button): add ButtonPress long-press detector + unit tests`
   — Adds the new host-testable `esp32-s3/lib/ButtonPress/` library
   (`ButtonPress.{h,cpp}`) with the `PressPhase { Idle, Short, Long }` API,
   no Arduino deps in the core, plus Unity tests under
   `esp32-s3/tests/unit/test_button_press/` covering short / threshold /
   past-threshold / bounce / reset. Also adds the three new `cfg::`
   constants in `Config.h`.

3. `feat(firmware): open 2-min BLE advertising window on long-press wake`
   — Wires the `ButtonPress` library into `setup()` to classify the wake as
   `ColdBoot` / `PhotoWake` / `LongPressWindow`; adds the
   `enum class ConnectivityMode` statics; makes `loop()` switch the idle
   timeout by mode (2-min cap from the threshold instant vs 5-min
   `IDLE_TIMEOUT_MS`); adds the activity-promotion hook at the top of
   `handleBleCommand()`. Leaves the Wokwi sim branch diverged behind the
   existing `#if`. Adds the five new E2E test files under
   `02_nominal_capture/` and `03_robustness_and_limits/`.

After all three commits: `./test.sh all` and `./test.sh e2e`. Any failures
get fixed before the feature is marked implemented; results are documented in
`features/2026-07-20-0005-c206a6b0-ble-long-press-advertising/negotiation.log`
as `tested:` and `e2e_tested:` lines (the log is implementation-phase only and
is not created by this review step).

## 6. E2E Test Plan

All tests live under `esp32-s3/tests/e2e/` and use the
`WokwiDevice` HAL from `esp32-s3/tests/e2e/device_driver.py` (see the
`press_shutter_button(duration_ms)` helper at `:57-90`, `wait_for_serial`
at `:40-55`, `verify_entered_sleep` at `:255-277`, `verify_file_written` at
`:279-306`, `verify_no_crash` at `:333-365`). Tests run via `./test.sh e2e`
after implementation. The diagram fix from commit 1 is a hard prerequisite
for every test in this section — without it, `btn1` is wired to GPIO 4 and
no button press reaches the firmware.

### 01_system_ready/

No new tests in this directory for Phase 1. The cold-boot regime is unchanged
and is already covered by existing tests. (A future phase may add a system-ready
test that asserts the device *does not* open an advertising window on cold
boot.)

### 02_nominal_capture/

#### `02_nominal_capture/test_short_press_still_captures.py`
- **User story**: A short press (release below the 2 s threshold) still
  captures a photo exactly as it does today — no regression in the primary
  capture flow.
- **Steps**: `wait_for_serial("[BOOT] EXT1 wakeup")` →
  `press_shutter_button(duration_ms=200)` → `wait_for_serial("[SAVED]")` →
  `run(timeout_ms=15000)`.
- **Assertions**:
  - `"[SAVED] photo_\\d{6}\\.jpg"` matches in the serial log (use
    `verify_file_written`).
  - `"BLE advertising window active"` does NOT appear in the serial log.
  - `verify_no_crash()`.

#### `02_nominal_capture/test_long_press_opens_ble_window.py`
- **User story**: A button held ≥ 2 s opens the BLE advertising window for
  2 minutes, then the device goes to deep sleep on its own with no app
  activity.
- **Steps**: `wait_for_serial("Setup complete")` →
  `press_shutter_button(duration_ms=2100)` →
  `wait_for_serial("BLE advertising window active")` → `delay(120000)` →
  `wait_for_serial("Entering deep sleep")` → `run(timeout_ms=150000)`.
- **Assertions**:
  - `"BLE advertising window active"` appears.
  - `"[SAVED]"` does NOT appear (photo is skipped on long-press).
  - `"Entering deep sleep"` appears after the 2-minute window elapses (via
    `verify_entered_sleep()`).
  - `verify_no_crash()`.

#### `02_nominal_capture/test_ble_command_promotes_mode.py`
- **User story**: When the app sends an app-level command (PROV) during the
  advertising window, the device promotes from the 2-minute cap to the full
  5-minute connectivity idle timeout and stays awake longer than 2 minutes.
- **Steps**: `wait_for_serial("BLE advertising window active")` →
  `press_shutter_button(duration_ms=2100)` → inject a BLE write of
  `"PROV:TestSSID,testpass"` on the Command characteristic (extend
  `device_driver.py` with a BLE-write helper, or use the existing Wokwi BLE
  central feature if available; document the exact mechanism in the test)
  → `wait_for_serial("promoting to full connectivity mode")` →
  `delay(125000)` (longer than the 2-min cap; should still be awake) →
  `delay(300000)` (then idle for 5 min from promotion) →
  `wait_for_serial("Idle timeout reached")` →
  `wait_for_serial("Entering deep sleep")` → `run(timeout_ms=450000)`.
- **Assertions**:
  - `"promoting to full connectivity mode"` appears.
  - `"CONNECTED:STA"` appears (PROV succeeded, assuming test credentials and
    a mock or real AP).
  - `"Idle timeout reached"` appears (proves it switched to the 5-min
    idle path, not the 2-min window-cap path).
  - `verify_entered_sleep()`.
  - `verify_no_crash()`.
- **Note**: if Wokwi cannot inject a BLE write in Phase 1, mark this test
  `@pytest.mark.skip` with a clear TODO and a manual runbook; do NOT weaken
  the assertion to a no-op. File an `issue:` line in `negotiation.log` during
  implementation if Wokwi BLE injection turns out to be unavailable.

### 03_robustness_and_limits/

#### `03_robustness_and_limits/test_long_press_bounce.py`
- **User story**: A bouncy button (rapid press-release jitter followed by a
  sustained hold) still triggers the long-press window exactly once — no
  double fires, no false short-press classification.
- **Steps**: `wait_for_serial("[BOOT] EXT1 wakeup")` → simulate bounce:
  alternate `press_shutter_button(duration_ms=30)` + `delay(20)` three
  times, then `press_shutter_button(duration_ms=2100)` →
  `wait_for_serial("BLE advertising window active")` →
  `run(timeout_ms=15000)`.
- **Assertions**:
  - `"BLE advertising window active"` appears exactly once (count occurrences
    in the serial log with a regex).
  - `"[SAVED]"` does NOT appear.
  - `verify_no_crash()`.

#### `03_robustness_and_limits/test_long_press_transfer_complete.py`
- **User story**: A `TRANSFER_COMPLETE` command received during the long-press
  advertising window triggers the existing teardown path (stop advertising,
  BLE deinit, re-arm wake source, deep sleep) — identical to today's behavior.
- **Steps**: `wait_for_serial("BLE advertising window active")` →
  `press_shutter_button(duration_ms=2100)` → inject a BLE write of
  `"TRANSFER_COMPLETE"` on the Command characteristic →
  `wait_for_serial("Shutting down radios")` →
  `wait_for_serial("Entering deep sleep")` → `run(timeout_ms=15000)`.
- **Assertions**:
  - `"Shutting down radios (TRANSFER_COMPLETE)"` appears (the existing log at
    `main.cpp:258`).
  - `"Radios shutdown complete"` appears (`main.cpp:264`).
  - `"EXT1 wakeup configured on GPIO 0"` appears (re-armed; `main.cpp:126`).
  - `verify_entered_sleep()`.
  - `verify_no_crash()`.
- **Note**: same BLE-injection caveat as the promote test; `issue:` in
  `negotiation.log` if Wokwi cannot deliver the write.

After implementation: `./test.sh e2e` and record results in
`negotiation.log` as `e2e_tested:` lines.

## 7. Examples

The following inspirational projects under `esp32-s3/examples/` (referenced
in `esp32-s3/AGENTS.md:101-145`) informed this design:

### BLE placeholder (`esp32-s3/AGENTS.md:140-144`)
- **Relevance**: confirms the project has no pre-existing BLE peripheral
  example to model long-press advertising on, so this feature *is* the first
  advertising lifecycle refinement; the existing GATT server in
  `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp:69-103` is the
  authoritative reference. The placeholder's "Memory limits for BLE stack
  and advertising data" guidance is honored by keeping per-session state at
  ~16 B and adding zero new advertising payloads.

### `Esp32-CamWebsocket` (`esp32-s3/AGENTS.md:104-132`)
- **Relevance**: documents the fixed GPIO assignments for the camera bus
  (e.g., `Y2_GPIO_NUM = GPIO 5`, plus D0–D7, VSYNC, HREF, PCLK, SDA/SCL). The
  decision to keep the button on GPIO 0 (not GPIO 4) was driven by exactly
  this — the `Config.h:19-20` comment links the GPIO 4 abandonment to the
  camera SCCB SDA line that this example documents. The long-press feature
  touches none of the camera pins; the only GPIO in play is the button, and
  it stays where it is.

### I2S placeholder (`esp32-s3/AGENTS.md:133-139`)
- **Relevance (negative)**: confirms there is no DMA / ISR-heavy subsystem
  in play for Phase 1. The long-press path remains poll-only, consistent
  with the placeholder's caution about DMA memory and ISR constraints.

No production BLE peripheral example is referenced because the only
authoritative BLE peripheral implementation in the repo is
`esp32-s3/lib/BleConnectivity/`, which this feature deliberately does not
modify.

## 8. Risks & Mitigations

- **Risk: introducing an ISR for button timing would crash the BLE/Wi-Fi
  stack.**
  - **Mitigation**: the ButtonPress library uses `millis()` + `poll()` only.
    `esp32-s3/AGENTS.md` constraints and the existing poll + `delay(10)`
    design at `main.cpp:106-115` are the precedent. No `attachInterrupt()`
    anywhere in the new code. Code review gate: grep the diff for
    `attachInterrupt` / `gpio_isr_handler` / `xQueueSendFromISR`.

- **Risk: re-arming EXT1 while the button is still LOW → immediate re-wake
  loop.**
  - **Mitigation**: `waitForButtonRelease()` (`main.cpp:106-115`) is
    mandatory on the long-press path too — the implementation plan calls it
    unconditionally after the phase switch, mirroring today's behavior at
    `main.cpp:240`. The comment at `main.cpp:101-104` is the authoritative
    rationale.

- **Risk: a 4-second hold would shrink the 2-minute window to 1:58 if the
  window were measured from release.**
  - **Mitigation**: `s_modeStartMs = millis() - cfg::BUTTON_LONG_PRESS_MS`
    anchors the window to the threshold-crossing instant, so any hold ≥ 2 s
    leaves exactly `BLE_ADVERTISING_WINDOW_MS` of window regardless of how
    long the user keeps pressing.

- **Risk: PING storms could be used to keep the device awake forever by
  repeatedly promoting.**
  - **Mitigation**: PING is short-circuited inside `onWrite` at
    `BleConnectivity.cpp:22-29` and never reaches `handleBleCommand()`, so
    the promotion hook at the top of `handleBleCommand()` is unreachable
    from PING. PONG is emitted internally and is not a command path either.
    Only `PROV`, `START_SOFTAP`, `HOTSPOT`, `TRANSFER_COMPLETE`, `UNKNOWN`
    promote — all of which represent genuine app activity.

- **Risk: the Wokwi sim branch at `main.cpp:221-229` diverges from real
  hardware and would either break or silently mask the new behavior.**
  - **Mitigation**: the new three-regime `setup()` code lives inside the
    existing `#else` (non-Wokwi) block; the diverged Wokwi `while(true) {
    simulateDeepSleep(); capturePhoto(); }` loop is left untouched in Phase
    1 and a comment marks the gate. The negotiation log should record this
    if a future phase wants Wokwi parity.

- **Risk: the pre-existing `btn1 → esp:4` wiring bug means every Wokwi button
  test is a no-op today, and the new tests would silently pass without the
  fix.**
  - **Mitigation**: commit 1 (`fix(diagram): wire btn1 to GPIO 0`) is a hard
    prerequisite and **must** land before the feature commits. The
    Implementation Plan orders it first; the test plan documents that it is
    a prerequisite for every E2E test in this feature.

- **Risk: a non-critical subsystem failure during the long-press window
  (camera, mDNS, HTTP, storage) could hang the device awake past the 2-minute
  cap.**
  - **Mitigation**: the window-close path calls only
    `configureExt1Wakeup()` + `enterDeepSleep()` and does **not** call any
    subsystem teardown, so a failed subsystem cannot block sleep. Any future
    change that adds subsystem actions at window close must wrap them in
    best-effort try/log/continue blocks. The existing
    `LOG_ERROR(TAG_CAM, "Camera initialization failed")` at `main.cpp:215`
    already follows this pattern.

- **Risk: contract drift — the contract says nothing about a long-press
  window, so the app has no way to know the device is in this mode.**
  - **Mitigation (this feature)**: by design, the on-wire contract is
    unchanged (`/contracts/ble/gatt-profile.yaml` is not modified). The
    long-press window is a device-side lifecycle detail: advertising is
    already on, the same GATT characteristics carry the same payloads, the
    app connects and commands exactly as it does in connectivity mode. The
    only externally observable difference is the shorter 2-minute idle
    timeout before sleep, which the app already handles by issuing
    `TRANSFER_COMPLETE` when done. A future phase that wants the app to
    *know* it is in the long-press window will require a contract change
    and is explicitly out of scope (see `feature.md` §5 Open Questions).

- **Risk: build / lint regression from new code.**
  - **Mitigation**: `clang-format -i` on the changed files, then
    `clang-format --dry-run --Werror`; `pio run` for the firmware build;
    `./test.sh all` for the full suite. All must pass before
    implementation is marked complete.