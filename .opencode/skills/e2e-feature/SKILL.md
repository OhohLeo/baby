---
name: e2e-feature
description: "Run contract-driven full-stack E2E tests for a feature: mock the device with Prism (HTTP from openapi.yaml) and Bumble (BLE from gatt-profile.yaml), drive the real Expo UI with Maestro, orchestrated by Pytest. Use after a feature is implemented to validate the mobile app against a simulated ESP32-S3 end-to-end."
---
# E2E Feature

Drives the **QA/Test agent** (`@qa`) to validate a feature **end-to-end** — the *real* Expo UI talking
to a *simulated* ESP32-S3 — without any hardware or flashing. This is the full-stack counterpart to:

- **test-feature** — headless unit tests (native Unity for firmware, Jest + BLE mocks for the UI).
- **`esp32-s3/tests/e2e/`** — firmware-only E2E via the Wokwi simulator (serial-log assertions).

This skill closes the loop between them: it exercises the shipped mobile app against a device that is
synthesised **directly from `/contracts`**, so the UI and firmware views of a feature can never silently
drift. Every assertion ties back to `/contracts`. See `AGENTS.md` for the repo map.

## Architecture
Four layers, each with a single responsibility, all driven by the contracts:

- **Wi-Fi / HTTP mock — Prism.** Spins up a local mock HTTP server straight from
  `contracts/http/openapi.yaml`. Endpoints, schemas, examples and status codes come from the OpenAPI
  doc — nothing is hardcoded in the test harness.
- **Bluetooth mock — Bumble** (Google's BLE stack). Parses `contracts/ble/gatt-profile.yaml` (validated
  against `contracts/ble/gatt-schema.json`) and stands up a virtual BLE peripheral: one service per
  entry, one characteristic per child, advertising the contract's `device_name`. The app's real BLE
  scan discovers it like a physical device.
- **Mobile UI automation — Maestro.** Declarative YAML flows describe user actions and screen
  assertions against the Expo app.
- **Test orchestrator — Pytest.** The lifecycle controller: starts/stops the mocks, waits for
  readiness, drives Maestro, and validates exit codes.

**Contract-driven sync is the whole point:** the mocks ingest `/contracts` at runtime. Add a path to
the OpenAPI doc or a characteristic to the GATT profile and it appears in the simulated device with no
harness changes — only new Maestro flows + Pytest cases.

## Directory layout
The harness lives under `ui/tests/e2e/` (the UI app is the system under test), mirroring the journey
structure of `esp32-s3/tests/e2e/`:

```
ui/tests/e2e/
├── README.md                 # prerequisites + how to run
├── requirements.txt          # pytest, bumble, pyyaml, jsonschema, httpx
├── conftest.py               # fixtures: wifi_mock, ble_mock, simulated_device
├── mock_driver.py            # SimulatedDevice HAL (declarative test API)
├── mocks/
│   ├── wifi_mock.py          # Prism subprocess wrapper (ingests openapi.yaml)
│   └── ble_mock.py           # Bumble peripheral built from gatt-profile.yaml
├── flows/                    # Maestro YAML flows, by journey
│   ├── 01_system_ready/
│   ├── 02_nominal_capture/
│   └── 03_robustness_and_limits/
├── 01_system_ready/          # Pytest test_*.py, by journey
├── 02_nominal_capture/
└── 03_robustness_and_limits/
```

## Workflow
A generic, repeatable path for taking *any* new IoT feature to a green E2E suite.

### 1. Contract Definition (do this first)
The contract is the source of truth, so update it before writing a single test.
- Add/adjust HTTP surface in `contracts/http/openapi.yaml` (paths, schemas, **examples** — examples make
  Prism responses deterministic).
- Add/adjust BLE surface in `contracts/ble/gatt-profile.yaml` (services, characteristics, `properties`,
  `format`).
- Lint before continuing — an unvalidated contract poisons every mock built from it:

  ```bash
  npm --prefix contracts run validate-all
  ```

### 2. Simulation Setup (the backend)
The mock scripts ingest the contracts dynamically — never hardcode endpoints or UUIDs.
- `mocks/wifi_mock.py` points Prism at `contracts/http/openapi.yaml` and exposes `base_url` +
  `wait_ready()` (polls `GET /health`). New endpoints are served automatically.
- `mocks/ble_mock.py` loads the GATT YAML, validates it against `gatt-schema.json` (fail fast on drift),
  then iterates services→characteristics, mapping `properties` → Bumble characteristic flags and
  `format` → byte encoding. New characteristics advertise automatically.

### 3. Test Lifecycle Orchestration (`conftest.py`)
Fixtures own the background processes so tests stay declarative and leak nothing:
- session-scoped `wifi_mock` / `ble_mock`: start the process → `wait_ready()` → `yield` → guaranteed
  teardown (idempotent `stop()`).
- function-scoped `simulated_device`: wires both mocks + the Maestro runner into the `SimulatedDevice`
  HAL so each test gets a clean device.
- Readiness is **polled**, never slept — see Stability below.

### 4. UI Scenario Design (Maestro)
Write one declarative flow per scenario under `flows/<journey>/`:
- Stage the simulated state through the HAL (Prism response / BLE characteristic value), launch the
  flow, and assert the app renders the right state.
- Use `assertVisible` / `extendedWaitUntil` with explicit timeouts rather than fixed waits.

### 5. Execution (master runner)
Pytest is the master runner. Each test stages device state, then calls the HAL `run_flow(name)`, which
shells `maestro test ui/tests/e2e/flows/<name> --format junit` and returns success on exit code `0`.
Pytest aggregates the results into the suite verdict.

```bash
pip install -r ui/tests/e2e/requirements.txt   # one-time: pytest, bumble, ...
pytest ui/tests/e2e -q                          # run the full E2E suite
```

## Stability (avoid flaky tests)
- **Poll for readiness, don't sleep.** Gate on `GET /health` (Prism) and on the advertisement /
  connection callback (Bumble); use bounded retries with backoff for async BLE notify propagation.
- **Pinned ports + guaranteed teardown.** Fixtures `yield` then always `stop()`; never leak a Prism or
  Bumble process between runs.
- **Deterministic payloads.** Prefer OpenAPI `examples` (or a seeded generator) so responses are stable.
- **Session-scoped mocks** to amortise startup cost and reduce per-test startup flake; reset only the
  mutable characteristic/response state per test.
- **Maestro waits are explicit** (`extendedWaitUntil`, timeouts) — no bare delays.

## Rules
- `@qa` writes **only** `ui/tests/e2e/**` and `/contracts` — never production code.
- Mocks must be **contract-driven**; a green suite that diverges from `/contracts` is a bug, not a pass.
- E2E follows implementation, so after a run `main` appends a `tested:` line summarising the result to
  `features/<feature-name>/negotiation.log` (consistent with **test-feature**).
- The per-feature E2E test list is authored by `@ui` in `features/<feature-name>/ui_spec.md` §6.

## Usage
```
@main e2e feature: <feature-name>
```
