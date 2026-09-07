---
id: <YYYY-MM-DD-HHmm>-<8hex>-<slug>   # equals the branch name minus `features/`
title: <same title as feature.md>
spec: esp32
status: under_review   # under_review | objection_raised | agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict
<Is the proposed contract feasible on ESP32-S3? Summarise key risks, or "No objections.">

## 2. Active Objections
> One block per objection, format below. The frontmatter is the only place the state is written:
> while any block is open, `status: objection_raised` and `objection_count` = the number of open
> blocks. Never restate the status inside this file.

<!-- template — copy per objection:
- Field: `telemetry.frequency`
  Issue: 1000 Hz exceeds safe sampling + RAM budget (≤512 KB per feature).
  Proposal: cap at 100 Hz.
  Location: feature.md §2 Shared Contract
-->

## 3. Resolved Objections
<!-- move a block here once feature.md addresses it -->

<!-- When no open objections remain: set frontmatter status: agreed, objection_count: 0.
     `./features.sh check` verifies this against feature.md. -->

## 4. Implementation Plan
> Filled by the `esp32` agent once §2 objections are resolved, before setting `status: agreed`.
> Describe the device-side work concretely so it can be executed without re-deriving it.
> Respect the hardware constraints in `esp32-s3/AGENTS.md` (ESP32-S3: heap/flash budget,
> GPIO conflicts, power draw, Wi-Fi/BLE coexistence).
>
> **This section contains ALL technical details** that were excluded from `feature.md`:
> - Pin assignments and RTC GPIO bank validation
> - Memory layout (RTC variables, buffers, RAM footprint)
> - ESP-IDF / Arduino API calls and configuration
> - Execution flow diagrams
> - Watchdog, serial, and power management guardrails
> - Log formats and error handling implementation
> - Concrete implementation steps

- Files / modules: <which source files in `esp32-s3/` get created or changed>
- GATT / HTTP surface: <callbacks/handlers to add, with exact UUIDs / endpoints from `contracts/`>
- Data & memory: <buffers, types, heap/PSRAM footprint>
- Pin configuration: <GPIO assignments, pull-up/pull-down, RTC capabilities>
- Execution flow: <step-by-step sequence with API calls>
- Tests: <Unity host tests under `esp32-s3/tests/unit/` to add>. Run `./test.sh unit`, then `./test.sh all` before handing back.

<!-- example:
- Files: esp32-s3/src/device_info.cpp (new), esp32-s3/src/ble_gatt.cpp (wire up service)
- GATT: register read chars 0x2A26 (Firmware Rev) & 0x2A27 (Hardware Rev) on service 0x180A.
- Data: two const char* from build flags; negligible RAM.
- Tests: esp32-s3/tests/unit/test_device_info/ asserts values & read-only properties.
-->

## 5. Commit Plan
> Ordered list of the commits `/feature implement` should produce, each a Conventional Commit
> subject (≤50 chars) plus one sentence on what it contains. Keep commits atomic.
> After all commits, run `./test.sh all` and document results in `negotiation.log`.

<!-- example:
1. `feat(ble): add device information service` — register the 0x180A service skeleton.
2. `feat(ble): expose firmware & hardware revisions` — add read chars 0x2A26/0x2A27.
3. `test(ble): cover revision characteristic reads` — Unity host tests for values/properties.
-->

## 6. E2E Test Plan
> List the End-to-End tests to add under `esp32-s3/tests/e2e/` organized by user journey.
> Each entry must specify the test file path, the user story it validates, and the
> Wokwi automation steps (button presses, sensor changes, serial assertions).
> Use the existing directory structure:
> - `01_system_ready/` — boot states and system availability
> - `02_nominal_capture/` — standard user workflows
> - `03_robustness_and_limits/` — edge cases, stress, hardware failures
>
> After implementation, run `./test.sh e2e` to validate all scenarios.

<!-- example:
### 01_system_ready/test_boot_with_sd.py
- **User Story**: System boots with valid SD card and enters ready state.
- **Steps**: wait-serial "Setup complete"
- **Assertions**: "SD card initialized" in serial log

### 02_nominal_capture/test_single_click.py
- **User Story**: Single button press triggers photo capture.
- **Steps**: wait-serial "Setup complete" → delay 1000ms → press btn1 200ms → wait-serial "Button re-enabled"
- **Assertions**: "Button pressed", "written", "Button re-enabled" in serial log
-->
