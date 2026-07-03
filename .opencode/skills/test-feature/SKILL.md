---
name: test-feature
description: "Write and run hostile playground/simulation tests for a feature across the ESP32 (native Unity) and Expo (headless Jest + BLE mocks) sides, validating payloads against /contracts. Use after a feature is implemented, or any time the QA agent should harden a feature against disconnects, overflows, and malformed input."
---
# Test Feature

Drives the **QA/Test agent** (`@qa`) to harden a feature with playground and simulation tests.
This is the testing counterpart to **implement-feature**: developers prove the happy path, QA
proves the system survives a hostile environment. See `AGENTS.md` for the repo map.

## Playground architecture
Two isolated sandboxes let each side run with a simulated peer — no hardware, no flashing:

- **Expo UI Playground** (`ui/src/app/playground.tsx` + `ui/src/playground/**`) — a hidden route
  that swaps the real BLE/HTTP transport for `ble-mock-service.ts`. Simulate an MJPEG stream,
  inject hardware errors (`CAMERA_FAILURE_ERR`, `LOW_BATTERY_WARN`), and dial network latency.
- **ESP32 Native Host Playground** (`esp32-s3/tests/unit/**`, `[env:native]`) — compiles the C++ core
  logic with GCC/Clang on the host, mocking the HAL/camera with dummy buffers and feeding the
  state machine simulated UI commands.

## Workflow
1. **Confirm scope.** `features/<feature-name>/feature.md` should be `status: validated` (or
   implemented). Read §2 *Shared Contract* and the relevant `/contracts/http/openapi.yaml` /
   `/contracts/ble/gatt-profile.yaml`.
2. **Invoke `@qa`** to enumerate hostile cases per field/characteristic/endpoint and write tests:
   - BLE disconnect mid-payload, MTU/payload overflow, malformed JSON, latency, range boundaries.
   - Battery decay / `LOW_BATTERY_WARN`, `CAMERA_FAILURE_ERR`, Wi-Fi drop during a 2 MB stream.
   - **Contract drift**: assert mock payloads + code under test match `/contracts` exactly; any
     divergence must fail.
3. **Run the gate** (the same three steps CI runs on every PR):

   ```bash
   # Step 1 — Native C++ tests (instant, no flashing)
   pio test -e native -d esp32-s3

   # Step 2 — Headless Expo Jest tests with BLE mocks
   yarn workspace ui run test:ci

   # Step 3 — Validate schemas against the contracts
   yarn workspace iot-contracts run validate-all
   ```
4. **Report.** Surface any failure with the offending payload and the contract line it violates.
   Testing follows implementation, so `main` appends a `tested:` line to
   `features/<feature-name>/negotiation.log` summarising the run (pass, or the failing case).

## Rules
- `@qa` **never** edits production logic — only test suites, mocks, and the `playground` route.
- Every assertion ties back to `/contracts`; a green suite that drifts from the contract is a bug.
- Expo tests are headless (native modules mocked); C++ tests compile on `x86_64` (no HAL).

## Usage
```
@main test feature: <feature-name>
```
