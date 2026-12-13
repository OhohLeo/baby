# PoC Battery Implementation Plan

> **For agentic workers:** Follow the repository feature workflow. Execute the
> domain plans and commit lists in the ESP32 and UI specs, with tests before
> implementation and a final independent whole-branch review.

**Goal:** Expose estimated PoC battery readings over Bluetooth/Wi-Fi and maintain
white charging/full indication, including without a connected application.

**Architecture:** A firmware-owned cached estimate feeds a compact canonical
BLE/SSE event and HTTP snapshot. The application validates either transport into
one ephemeral per-device state. Early battery-only wake/standby paths preserve
the indication without starting camera, storage or communication services.

**Tech stack:** Existing Arduino ESP32, CH32V003 adapter, NimBLE, asynchronous
HTTP server, Expo/React Native, Paper, zustand, Jest and the existing E2E stacks.

**Spec:** `docs/superpowers/specs/2026-12-13-poc-battery-design.md` and
`features/2026-12-13-1158-8daf58b1-poc-battery/feature.md`.

## Global Constraints

- No added hardware, wiring or dependencies. PoC supports measurement; other
  targets report unsupported by default.
- Blink: 500 ms white, 500 ms off. Full indication is explicitly estimated and
  can persist on a full unplugged battery. Never claim reliable USB presence.
- `GET /battery` returns `BatteryStatus`. `GET_BATTERY` returns
  `BATTERY:<mv>,<pct>,<C|N|F|U|X>`. Canonical fields, consistency constraints and
  cadence are in `contracts/`; existing `STATUS` remains transport-only.
- No hardware reads from HTTP/BLE callbacks. Battery-only wakes do not start
  camera, SD, radio sessions or captures. Preserve normal shutter wake actions.
- App battery failures remain optional; no connection errors or transport
  switching. Invalid payloads do not replace valid samples. Disconnected,
  expired or previous-session samples are visibly stale.
- Domain details and atomic commit subjects are authoritative in each spec's
  sections 4 and 5. Agents own their respective spec and implementation files;
  root owns contracts, feature state, integration and commits.

## Review Focus

1. Timer wake mistaken for a shutter event, or charge standby unable to serve a
   button: test early branch and both short/long button actions.
2. Charge signal polarity, invalid ADC data or voltage relaxation mistaken for
   certain USB presence: test inversion, estimator stability and unavailable
   readings; explicitly reserve calibration for physical tests.
3. Radio teardown or LED initialization clearing full-white holds: test physical
   output model across sleep and wake, with normal lifecycle regression tests.
4. Old HTTP completion overwriting a newer BLE/SSE event or another session:
   test request generation/revision guards and per-device isolation.
5. Legacy firmware silence or an invalid event breaking an otherwise usable
   session: test bounded local compatibility handling and continued capture.

## Task 1: Shared contract and reviewed plans

Files: `contracts/http/openapi.yaml`, `contracts/ble/gatt-profile.yaml`, the three
feature documents and this approved design/plan.

Produces: additive battery snapshot/command/token vocabulary, deterministic
HTTP example, reviewed domain implementation plans.

- [x] Validate the HTTP and BLE contracts using
  `yarn workspace iot-contracts run validate-all`; expect no errors.
- [x] Obtain both domain reviews with zero objections, open the implementation
  log and set feature status to validated using the repository gate.
- [x] Commit the contract/design milestone with the hooks enabled.

## Task 2: Firmware estimation, transport and power integration

Files, exact interfaces, thresholds, tests and commit boundaries are in
`features/2026-12-13-1158-8daf58b1-poc-battery/esp32_spec.md` sections 4–6.

Consumes: the Task 1 wire contract. Produces: cached HTTP snapshots and canonical
BLE/SSE events, plus charging and estimated-full LED/power behavior.

- [x] Follow the ESP32 section 5 items in order; run each named new test before
  its implementation to establish RED, then implement and establish GREEN.
- [x] Run host tests for estimator, LED and power paths; compile the PoC, Dev
  and simulator targets and the required Unity suites. Run lint/full firmware
  gate. Record exact outcomes and physical-test limitations.
- [x] Commit each verified atomic item through the feature commit workflow.

## Task 3: Application reception and presentation

Files, interfaces and two atomic commits are in
`features/2026-12-13-1158-8daf58b1-poc-battery/ui_spec.md` sections 4–6.

Consumes: Task 1 BatteryStatus and BATTERY tokens. Produces: validated ephemeral
per-device samples, shared BLE/SSE handling, bounded optional reads and an
accessible localized active-device battery row.

- [x] Establish RED for the parser/service/store and implement to GREEN; repeat
  for request lifecycle, stale/late response behavior and FR/EN presentation.
- [x] Run `yarn workspace ui test --runInBand` and
  `yarn workspace ui run check`; expect all tests and checks to pass.
- [x] Commit the two section 5 items with their tests, keeping hooks enabled.

## Task 4: End-to-end evidence and final review

Files: `ui/tests/e2e/**`, applicable firmware witnesses and `negotiation.log`.

- [x] E2E agent implements the available application journeys using the contract
  HTTP example and shared stateful test device for transitions and legacy cases.
  Physical firmware journeys remain planned until a bench device is available.
- [x] Attempt applicable web/Android/firmware E2E suites. Diagnose environmental
  failures; distinguish unavailable runs from passing tests. Save a representative
  screenshot of the real application against the simulated device when possible.
- [x] Run the repository feature gate and root lint. Review the whole diff with
  an independent reviewer, fix material findings and rerun affected checks.
- [x] Report what was verified and what remains dependent on the physical board,
  without claiming that simulated tests establish battery accuracy or charge
  current. Keep the worktree and branch available; no merge or flash is implied.


## Final evidence and remaining validation

- Application: 39 Jest suites / 605 tests passed, full application checks passed.
- Web: 73 E2E tests passed, including 14 battery journeys. Screenshot of the real
  app against simulated device data: `/tmp/baby-battery-ui.png`.
- Firmware: eight host tests executed and passed. PoC, Dev and Wokwi firmware
  builds passed. Static analysis passed with no HIGH defects. Eighteen Unity
  suites compiled for each of Dev and PoC; no Unity cases ran on target.
- PoC size: 81,500 B RAM (+80 B), 1,258,177 B flash (+7,768 B) versus baseline.
- Independent review found a capture-preview lifetime race; the implemented
  atomic intake/ownership drain and executed shutdown regression address it.
- Android: no ADB device, zero Maestro cases. Physical battery voltage,
  charge-signal polarity, charging, LED, current and wake trials remain pending.
- Firmware simulator wrapper exited before running tests because no serial
  hardware was found. Direct simulator pytest reached one pass then a failure
  with no captured serial log. Automatic approval review rejected the next
  Wokwi diagnostic because it may send private firmware to the external service.
  No further remote attempt or bypass was made.
- [ ] Obtain explicit authorization for external Wokwi execution, diagnose the
  missing simulator serial log and finish its selected regression suite.
- [ ] Perform the physical battery/LED/power trials with the actual board.

All implementation changes are committed on the feature branch. The worktree is
preserved. No merge, push or hardware flash was performed.
