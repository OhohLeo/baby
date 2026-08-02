---
id: 2026-07-27-2325-8efb87e0-rgb-status-led
title: RGB status indicator LED for ESP32-S3 device lifecycle
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-07-27
---

# Feature: RGB status indicator LED for ESP32-S3 device lifecycle

## 1. Summary

Add a single RGB status-indicator LED to the ESP32-S3 camera device that mirrors the
device lifecycle the app already observes through BLE. The LED gives a user standing
next to the device an at-a-glance read of where the device is in its boot / pairing /
connected / capture / sleep flow, with no new app surface and no change to the
firmware↔app contract.

Scope is **device-only** (`@esp32-s3/`): the mobile app is not modified. The UI review
confirms the feature introduces no app-visible behavior change.

## 2. Shared Contract (firmware ↔ app)

### Hardware

- One three-channel RGB status LED driven by three discrete GPIO channels on the
  ESP32-S3 (R / G / B). No other sensors or actuators are introduced.
- Pin assignments, PWM channels, resolution, and LED drive polarity (common-anode vs
  common-cathode) belong in `esp32_spec.md`.
- No new wake source, no new button, no new storage, no battery ADC.

### Transport

- Protocol: N/A. The LED is a pure device-side visual side-effect of states the
  device already reaches and signals over the existing firmware↔app lifecycle. It
  adds no peer-visible behavior.
- **No contract change.** This Feature introduces **no** new GATT characteristics,
  UUIDs, services, `format` values, Command opcodes, or Status tokens, and **no**
  new HTTP paths/schema. The files `/contracts/ble/gatt-profile.yaml` and
  `/contracts/http/openapi.yaml` remain unchanged and normative, and must still
  pass `yarn workspace iot-contracts run validate-all`.

### Data Schema

- N/A. The feature carries no data over the wire.

### Behavior

The LED reflects these device states. Exact timings, blink cadences, fade curves, and
the mapping of "white / blue / red / magenta" to PWM duty cycles live in
`esp32_spec.md`; only the user-facing semantics are pinned here.

**Boot & self-test:**
- On entering `setup()`, the LED produces a brief white power-on flash.
- The device then runs its existing hardware self-test (camera sensor + MicroSD card).
- **Self-test passed**: the LED transitions to the BLE pairing visual.
- **Self-test failed**: the LED blinks red a fixed small number of times, the failure
  is logged, and the device halts (no further capture / BLE / sleep processing).

**Bluetooth LE states:**
- **BLE advertising / pairing**: the LED blinks blue.
- **BLE connected**: the LED is solid blue.
- **Command received / photo capture feedback**: the device emits a single brief
  white flash as visual feedback on any write to the existing Command characteristic,
  including the photo-capture command. This is a single unified feedback visual;
  capture is not visually distinguished from other Command writes.
- All state visuals above ride on already-defined contract surfaces: the existing BLE
  advertising/connect lifecycle and the existing Command characteristic write.

**Power management & deep sleep:**
- **Entering deep sleep**: the LED plays a magenta fade-out to off in the same window
  the device emits the existing `GOING_TO_SLEEP` Status notification — i.e.
  immediately before the BLE radio is torn down and deep sleep is entered, on whatever
  existing sleep path is taken. The new visual is anchored to that contract-level event,
  not gated on any one sleep trigger.
- **Sleep mode**: all LED channels are off during deep sleep to minimize power draw.

**Battery low alert:**
- Out of scope for this feature. The current ESP32-S3 build and the Wokwi simulation
  have no battery voltage ADC, so a low-battery visual cannot be driven from a real
  signal. A battery-alert visual is deferred to a follow-up feature that adds battery
  sensing hardware.

**Error-handling requirements:**
- The LED state machine MUST NOT block the main `loop()`, BLE event handling, the
  HTTP server request handlers, the shutter-button press detection, or the
  camera/MicroSD capture-and-save path. All LED transitions (including the power-on
  flash, red self-test blink, blue advertising cadence, Command-write flash, and
  magenta deep-sleep fade) are non-blocking with respect to existing device behavior.
- A self-test failure is logged and the device halts with the red-blink indication;
  the LED module does not gate whether the device halts — halt is owned by the existing
  boot path.
- LED drive failures (e.g. a channel that cannot be initialized) are logged and the
  device continues with the channels it could bring up; the LED does not become a
  boot blocker.

## 3. Verdict
- **ESP32**: Feasible — see `esp32_spec.md`. The LED driver is a small, self-contained
  module that hooks into existing state transitions (advertising start/stop, BLE
  connect, command write, capture, deep-sleep sequence). It adds no contract surface.
- **UI**: N/A — see `ui_spec.md`. The feature is device-only; the mobile app is not
  modified and observes no new behavior.

## 4. Acceptance Criteria
- [ ] On `setup()` the LED emits a brief white power-on flash before any other init
      output is required from the LED.
- [ ] After the existing camera + SD self-test passes, the LED transitions to the BLE
      pairing visual (blinking blue).
- [ ] If the camera or SD self-test fails, the LED blinks red a fixed number of times,
      the failure is logged, and the device halts.
- [ ] While BLE advertising, the LED blinks blue.
- [ ] While BLE is connected, the LED is solid blue.
- [ ] On any app→device Command write (including the photo-capture command), the LED
      emits a single brief white flash as feedback.
- [ ] Before entering deep sleep on any sleep path (inactivity timeout, `SLEEP` command,
      `TRANSFER_COMPLETE`, or long-press advertising window elapse), the LED plays a
      magenta fade-out to off.
- [ ] During deep sleep, all LED channels are off.
- [ ] The LED state machine does not block the main loop, BLE, HTTP, the shutter
      button, or capture/save.
- [ ] `pio run` builds clean and `./test.sh all` passes; no regression to existing
      capture / BLE / deep-sleep flows.
- [ ] No new GATT characteristics, UUIDs, services, Command opcodes, or Status tokens
      are added; `/contracts/ble/gatt-profile.yaml` and `/contracts/http/openapi.yaml`
      are unchanged and still pass `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- Exact GPIO pin assignments, PWM channels, frequency, resolution, and LED drive
  polarity — `esp32_spec.md`.
- Exact durations and blink cadences (power-on flash, blue advertising blink, white
  feedback flash, red failure blink count/timing, magenta fade-out curve) — `esp32_spec.md`.
- Whether and how the RGB channels are simulated under the `WOKWI_SIMULATION` build
  flag (the Wokwi diagram vs real hardware) — `esp32_spec.md`.
- Low-battery alert is deferred to a follow-up feature once a battery ADC pin/hardware
  is added.