---
name: feature-e2e
description: Step `e2e` of the baby blackboard feature workflow — validate a feature end-to-end with the real app against a Prism mock built from contracts/ (Playwright on web, Maestro on Android). Invoked by /feature e2e.
---
# Feature — e2e

Validates a feature end-to-end: the *real* Expo app against a *simulated* ESP32-S3, no hardware, no flashing. The unit-level counterpart lives inside `feature-implement`; firmware-only E2E (Wokwi serial assertions) lives in `esp32-s3/tests/e2e/`.

The point is contract-driven sync: Prism ingests `contracts/http/openapi.yaml` at runtime, so adding a path to the OpenAPI doc makes it appear in the simulated device with no harness change — only new tests. Every assertion ties back to `contracts/`; a green suite that has drifted from the contract is a bug, not a pass.

BLE is mobile-only, so web E2E covers HTTP; BLE contract validation belongs to the firmware E2E suite and the Android flows.

## Workflow
1. **Contract first.** Update `contracts/http/openapi.yaml` (paths, schemas, and **examples** — examples are what make Prism responses deterministic), then lint:
   ```bash
   yarn workspace iot-contracts run validate-all
   ```
2. **Write the scenarios.** The per-feature E2E list is authored by the `ui` agent in `ui_spec.md` §6, organised as `01_system_ready/`, `02_nominal_capture/`, `03_robustness_and_limits/` (see `features/templates/ui_spec.md`). Delegate the writing to the `e2e` subagent: Playwright specs under `ui/tests/e2e/web/tests/`, Maestro flows under `ui/tests/e2e/android/flows/`. Never hardcode an endpoint the contract does not describe.
3. **Run.**
   ```bash
   ./tests.sh e2e web       # Playwright + Prism, dockerized
   ./tests.sh e2e android   # Maestro on a physical ADB device
   ./tests.sh e2e esp32     # Wokwi / bleak
   ```
4. **On failure, diagnose before re-running.** These stacks fail intermittently for a small set of known reasons — read `references/web-flakiness.md` or `references/android-flakiness.md` and map the symptom to its root cause. Do not add waits or retry blindly.
5. Append a `tested:` line to `negotiation.log` summarising the run — pass, or the failing case and the contract line it violates.

## Rules
- The `e2e` agent writes only under `ui/tests/e2e/**`; production code is a report, never a patch.
- Prefer auto-waiting (`expect().toBeVisible()`, `assertVisible`) over fixed delays.
- Keep web tests runnable in Docker; keep Maestro flows locale-deterministic.
