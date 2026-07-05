---
name: e2e-feature
description: "Run full-stack E2E tests for a feature: mock the device with Prism (HTTP from openapi.yaml), drive the Expo web app with Playwright or the Android app with Maestro. Use after a feature is implemented to validate the app against a simulated ESP32-S3 end-to-end."
---
# E2E Feature

Drives the **E2E web agent** (`@e2e-web`) and/or the **E2E Android agent** (`@e2e-android`) to
validate a feature **end-to-end** — the *real* Expo app talking to a *simulated* ESP32-S3 —
without any hardware or flashing. This is the full-stack counterpart to:

- **test-feature** — headless unit tests (native Unity for firmware, Jest + BLE mocks for the UI).
- **`esp32-s3/tests/e2e/`** — firmware-only E2E via the Wokwi simulator (serial-log assertions).

This skill closes the loop between them: it exercises the shipped app against a device that is
synthesised **directly from `/contracts`**, so the UI and firmware views of a feature can never silently
drift. Every assertion ties back to `/contracts`. See `AGENTS.md` for the repo map.

## Architecture
Two test targets, each with a single responsibility, all driven by the contracts:

### Web (Playwright + Prism)
- **Wi-Fi / HTTP mock — Prism.** Spins up a local mock HTTP server straight from
  `contracts/http/openapi.yaml`. Endpoints, schemas, examples and status codes come from the OpenAPI
  doc — nothing is hardcoded in the test harness.
- **Web UI automation — Playwright.** Drives the real Expo web app in a headless browser,
  performing user actions and asserting on rendered state.

### Android (Maestro + ADB)
- **Android app automation — Maestro.** Drives the real Expo app on a physical Android device
  connected via ADB, performing touch gestures and asserting on rendered state.
- **Same Prism mock** — the Android app connects to the same HTTP mock as the web app.

**Contract-driven sync is the whole point:** the mock ingests `/contracts` at runtime. Add a path to
the OpenAPI doc and it appears in the simulated device with no harness changes — only new tests.

**Note:** BLE is mobile-only (see `ui/src/services/ble.ts:8`), so web E2E tests focus on HTTP API
integration. BLE contract validation is covered by the firmware E2E suite and Android E2E flows.

## Directory layout
The harness lives under `ui/tests/e2e/` (the UI app is the system under test):

```
ui/tests/e2e/
├── web/                          # Playwright (web)
│   ├── Dockerfile                # Playwright test runner
│   ├── package.json              # Playwright dependencies
│   ├── playwright.config.ts      # Playwright configuration
│   ├── prism.Dockerfile          # Prism HTTP mock
│   └── tests/
│       └── app.spec.ts           # E2E tests for Expo web app
└── android/                      # Maestro (Android)
    └── flows/
        └── app.yaml              # E2E flows for Expo Android app
```

## Workflow
A generic, repeatable path for taking *any* new IoT feature to a green E2E suite.

### 1. Contract Definition (do this first)
The contract is the source of truth, so update it before writing a single test.
- Add/adjust HTTP surface in `contracts/http/openapi.yaml` (paths, schemas, **examples** — examples make
  Prism responses deterministic).
- Lint before continuing — an unvalidated contract poisons every mock built from it:

   ```bash
   yarn workspace iot-contracts run validate-all
   ```

### 2. Simulation Setup (the backend)
The mock script ingests the contract dynamically — never hardcode endpoints.
- `prism.Dockerfile` builds a Prism image that serves `contracts/http/openapi.yaml`.
- New endpoints are served automatically from the OpenAPI spec.

### 3. UI Scenario Design
**Web (Playwright):** Write Playwright tests under `web/tests/`:
- Stage the simulated state through API calls (Prism responses), navigate the app,
  and assert the app renders the right state.
- Use Playwright's auto-waiting and explicit assertions.

**Android (Maestro):** Write Maestro flows under `android/flows/`:
- Launch the app, interact via tap/swipe/input, assert rendered state.
- Use `id` selectors (backed by `accessibilityLabel`) for interactive elements.

### 4. Execution
**Web (Docker Compose):**
```bash
./tests.sh e2e web
```

**Android (host + ADB):**
```bash
./tests.sh e2e android
```

**Both:**
```bash
./tests.sh e2e
```

## Stability (avoid flaky tests)
- **Use auto-waiting.** Prefer `expect().toBeVisible()` (Playwright) or `assertVisible` (Maestro) over fixed waits.
- **Deterministic payloads.** Prefer OpenAPI `examples` so responses are stable.
- **Explicit timeouts.** Use `timeout` options for slow operations.

## Rules
- `@e2e-web` writes **only** `ui/tests/e2e/web/**` — never production code.
- `@e2e-android` writes **only** `ui/tests/e2e/android/**` — never production code.
- Mocks must be **contract-driven**; a green suite that diverges from `/contracts` is a bug, not a pass.
- E2E follows implementation, so after a run `main` appends a `tested:` line summarising the result to
  `features/<feature-name>/negotiation.log` (consistent with **test-feature**).
- The per-feature E2E test list is authored by `@ui` in `features/<feature-name>/ui_spec.md` §6.

## Usage
```
@main e2e feature: <feature-name>
```
