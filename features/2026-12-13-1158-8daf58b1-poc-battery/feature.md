---
id: 2026-12-13-1158-8daf58b1-poc-battery
title: PoC battery monitoring and charging indication
status: under_review
created: 2026-12-13
---

# Feature: PoC battery monitoring and charging indication

## 1. Summary

Allow the user to recharge the Waveshare PoC battery, see its estimated level,
voltage and charging state in the app over Bluetooth or Wi-Fi, and recognise
charging through the existing white LED indication. This first version uses the
existing hardware. Charging remains independent of the app and radio connections.

The user approved estimating battery state from the available charging indication,
battery voltage and its evolution. These observations cannot establish USB presence
or certify charge completion. The app and LED must preserve that distinction.

## 2. Shared Contract (firmware ↔ app)

### Hardware

- Waveshare ESP32-S3-CAM PoC with its existing charging circuit and RGB indicator.
- Connected Letremekov 102050 rechargeable battery, marked 1,000 mAh, 3.7 V,
  20260624.
- No additional components or wiring. Battery monitoring is supported on the PoC;
  Dev and Wokwi devices report it as unsupported by default.

### Transport

- The canonical names, formats and units are defined in
  `contracts/http/openapi.yaml` and `contracts/ble/gatt-profile.yaml`.
- Wi-Fi: `GET /battery` returns the `BatteryStatus` snapshot. The existing
  `GET /events` status stream carries the same `BATTERY` token as Bluetooth.
- Bluetooth: the bare `GET_BATTERY` command on the Baby Control `Command`
  characteristic requests one `BATTERY` token on the existing `Status`
  characteristic. No additional characteristic is introduced.
- The app requests a snapshot when a connection becomes usable and on demand.
  While awake, the device publishes changed battery data and periodic snapshots
  through the active transport. Battery observation during sleep does not open a
  radio session.
- Existing `STATUS` command responses retain their transport-query meaning.

### Data Schema

`BatteryStatus` contains the following fields:

- `supported`: boolean; whether this device supports battery monitoring.
- `voltage_mv`: integer or null; battery voltage in millivolts, within the valid
  range specified by `BatteryStatus`, null when unknown.
- `level_pct`: integer or null; estimated battery level in percent, from 0 to 100,
  null when unknown.
- `charge_state`: string enum `charging`, `not_charging`, `full_estimated`,
  `unknown` or `unsupported`.

The shared Bluetooth/SSE token is `BATTERY:<mv>,<pct>,<state-code>`.
`<mv>` and `<pct>` represent `voltage_mv` and `level_pct` respectively, with `-1`
for an unknown value. State codes are `C` for `charging`, `N` for `not_charging`,
`F` for `full_estimated`, `U` for `unknown` and `X` for `unsupported`.
`X` means `supported: false`; all other codes mean `supported: true`.
`unsupported` requires unknown voltage and level. `unknown` permits either both
valid numeric values (charge state undetermined) or both absent values (measurement
unavailable); mixed pairs are invalid. Other states require both numeric values. The Wi-Fi status stream preserves the token verbatim
through the existing `GET /events` status format.

### Behavior

- Battery cues never mask the connection colour (user decision 2026-12-14).
  Probable charging makes the current colour breathe smoothly to dark and back
  (about 1.5 s every 4 s); with no colour shown the same breath is white. A low
  level (below 15 %) off charge breathes towards red. Estimated full shows no
  cue. Command flashes stay visible; critical startup errors and the sleep fade
  keep the whole LED.
- Charging and non-charging labels explicitly describe estimates. An ambiguous
  charge indication must not be presented as confirmed charging; valid voltage
  and level remain available while the charge state is undetermined. Estimates
  expire when observations no longer support them.
- A high voltage alone does not mean full charge. Full is estimated only after
  an observed charge rise, once the voltage has stayed high for 30 minutes
  without climbing; it then shows 100 %. Probable charging holds until a
  qualified voltage fall disproves it. Voltage changes are evidence for the
  estimate, never proof of a USB connection.
- Estimated full charge is explicitly labelled as estimated. After unplugging a
  nearly full battery, the estimate can remain until subsequent observations
  revise it. No UI text or field claims a confirmed USB connection or
  certified charge completion.
- Monitoring remains available with no app connected and during sleep. Sleep
  requests still acknowledge and close communication services. In sleep the LED
  is dark; the device wakes briefly every 30 s for one measurement only, so a
  replug starts the white breath (typically within about 90 s) and a low level
  breathes red every few minutes. Battery observation must not itself trigger a
  photo, activate the camera or storage, or establish a radio connection. An
  unchanged voltage cannot guarantee detection or a fixed detection delay.
- Capture, storage, transport switching and ordinary user wake actions remain
  usable. Monitoring and blinking do not block these operations.
- The PoC can continue operating from its connected usable battery after USB
  power is removed. Measurements and sleep transitions must preserve its power
  supply rather than accidentally switching the board off.
- The app shows a compact badge at the end of the active device's name row in
  Settings: battery icon and estimated level, preceded by a green up arrow for
  probable charging or a red down arrow for probable discharging (user decision
  2026-12-14; voltage and the detailed text row are no longer displayed). Its
  accessible label states level and probable state, so state remains
  understandable without colour. No badge is shown without a numeric level.
  It does not derive remaining operating hours from the battery's nominal
  capacity or promise percentage accuracy.
- Invalid or unavailable measurements produce unknown values and an appropriate
  unknown state, never fabricated empty or full readings. Other device functions
  remain available. Neither monitoring capability nor voltage establishes that a
  battery is physically present.
- After disconnecting, the app clears the reading or explicitly marks it as old.
  Data from one device must not appear as a current reading for another device.
- Older firmware without `GET_BATTERY` responses or returning HTTP `404` for
  `/battery` remains usable. The app treats battery information as unavailable
  without declaring the device connection broken.

## 3. Verdict

- **ESP32**: Technical feasibility and implementation constraints are reviewed in
  `esp32_spec.md`.
- **UI**: Transport parity, presentation and compatibility are reviewed in
  `ui_spec.md`.

## 4. Acceptance Criteria

Checked criteria have software evidence from executed host tests and the real
application against simulated devices. Physical voltage accuracy, full-charge LED output and sleep/wake trials remain
pending. Real PoC trials confirmed BLE/HTTP/SSE battery telemetry, capture and
battery-powered Wi-Fi continuity. They also exposed a false charging indication
while unplugged; the corrected voltage-step inference was flashed and an operator
unplug/replug trial (2026-12-14) showed probable not-charging while unplugged,
probable charging with white blinking after replug, and expiry to undetermined
after about 90 s. State changes took about 30 s; the voltage-only percentage
differed by about 10 points between charging and discharging. A revision with
3 s buckets and a plug-context level floor was flashed: state changes now take
about 6 s and the level no longer jumps or falls while plugged. The board CHG
LED is not readable by software, so estimated full cannot be reached on this
board without added wiring.

- [ ] On the PoC with the connected battery, charging and battery information
  work without additional hardware or an app connection.
- [ ] Probable charging breathes the connection colour (white when dark) and a
  low level breathes red; estimated full shows no cue (charge breath physically
  observed; low level and full not yet observed).
- [x] Battery indication follows the stated priority relative to ordinary
  connection colours, command flashes and critical startup errors.
- [ ] The LED and app distinguish estimated full charge from probable charging,
  and neither claims reliable USB presence or certified charge completion.
- [x] Equivalent Bluetooth and Wi-Fi snapshots expose matching units, missing
  values and charging states through the exact shared contract vocabulary.
- [x] Connection, on-demand requests, changed readings and periodic awake
  snapshots refresh the app's battery information.
- [x] The app displays the estimated level badge with an accessible state label;
  disconnected or previous-device readings are never shown as current.
- [x] Unknown readings, unsupported devices and older firmware leave the rest of
  the app and the device connection usable without invented battery values.
- [ ] In sleep the LED stays dark between cues (no magenta flashes, physically
  observed); sleep requests still acknowledge and close communication services.
- [ ] Continued battery observation during sleep can infer probable charging when
  evidence is sufficient, without
  causing captures or opening camera, storage or radio services.
- [ ] Existing capture, storage, wake and transport-switching behaviour continues
  to work while the battery is monitored and a battery cue is active.
- [ ] Physical PoC trials cover charging, estimated-full indication,
  unplugging near full charge and detection from sleep; simulated checks are
  distinguished from physical evidence of voltage and charging behaviour.

## 5. Open Questions

- Technical estimation rules, measurement validation, observation cadence and
  power-management decisions belong in `esp32_spec.md`; presentation and legacy
  capability handling belong in `ui_spec.md`.
- Physical trials must establish the fitted board revision and assess the
  estimates against the connected battery. Percentage accuracy, remaining hours,
  reliable USB detection and software control of charging current are outside
  this first version's guarantees.
