# Full-stack E2E tests (contract-driven)

End-to-end tests that drive the **real Expo UI** against a **simulated ESP32-S3**, kept in
lockstep with `/contracts`. This is the full-stack counterpart to the headless unit tests
(`test-feature`) and the firmware-only Wokwi E2E suite (`esp32-s3/tests/e2e/`).

See the `e2e-feature` skill (`.opencode/skills/e2e-feature/SKILL.md`) for the authoring
workflow, and `ui_spec.md` §6 of a feature for its concrete test list.

## Architecture

| Layer        | Tool   | Source of truth                         |
|--------------|--------|-----------------------------------------|
| Wi-Fi / HTTP | Prism  | `contracts/http/openapi.yaml`           |
| Bluetooth    | Bumble | `contracts/ble/gatt-profile.yaml`       |
| Mobile UI    | Maestro| `flows/<journey>/*.yaml`                |
| Orchestrator | Pytest | `conftest.py` + `*/test_*.py`           |

The mocks ingest the contracts at runtime — no endpoint or UUID is hardcoded. Add to the
contract and it appears in the simulated device automatically.

## Layout

```
ui/tests/e2e/
├── conftest.py          # fixtures: wifi_mock, ble_mock, simulated_device
├── mock_driver.py       # SimulatedDevice HAL (declarative test API)
├── mocks/
│   ├── wifi_mock.py     # Prism subprocess wrapper
│   └── ble_mock.py      # Bumble peripheral built from the GATT profile
├── flows/<journey>/     # Maestro YAML flows
└── <journey>/test_*.py  # Pytest cases (01_system_ready, 02_nominal_capture, 03_robustness_and_limits)
```

## Prerequisites

- **Python deps:** `pip install -r ui/tests/e2e/requirements.txt`
- **Prism** (HTTP mock): resolved via `npx @stoplight/prism-cli` from `contracts/` (no global
  install needed), or set `PRISM_BIN` to a `prism` on your PATH.
- **Maestro** (UI automation): install from <https://maestro.mobile.dev>, or set `MAESTRO_BIN`.
- **BLE advertising** (optional/live): set `E2E_BLE_LIVE=1` and `BUMBLE_TRANSPORT`
  (e.g. `android-netsim` for the Android emulator). Without it, the BLE GATT table is still
  built and validated against the schema, but not advertised.

## App-under-test wiring

The Expo app must target the mocks during E2E:

- **HTTP:** point the app's API base at the Prism URL. The harness exports
  `E2E_HTTP_BASE_URL` to the Maestro process; wire the app to read it (e.g. via
  `EXPO_PUBLIC_API_BASE`) in the E2E build.
- **BLE:** Bumble advertises the contract's `device_name` and UUIDs, so the app's normal BLE
  scan discovers the virtual peripheral — no app change beyond pointing at the emulator's
  BLE bridge.
- Set `MAESTRO_APP_ID` to the app id used by the flows' `appId:` field.

## Running

```bash
pip install -r ui/tests/e2e/requirements.txt
pytest ui/tests/e2e -q
```

In a bare environment (no Prism / Maestro / BLE transport) the dependent tests **skip**
cleanly rather than fail. Validate just the BLE contract → GATT build directly:

```bash
python ui/tests/e2e/mocks/ble_mock.py
```

## Run in Docker / CI

For a reproducible run (identical locally and in CI), use the dockerized stack:

```bash
./tests.sh e2e
```

This builds and starts two services from `docker-compose.e2e.yml`:

- **`prism`** — the HTTP mock, built from the OpenAPI contract (`ui/tests/e2e/prism.Dockerfile`).
- **`e2e`** — the Pytest runner (`ui/tests/e2e/Dockerfile`), pointed at the Prism service via
  `E2E_HTTP_BASE_URL=http://prism:4010`.

Everything is **baked into the images at build time** (no source bind mounts), so the stack
also works under Docker-in-Docker, where compose can't see the runner's checkout. The wrapper
propagates the Pytest exit code (`--exit-code-from e2e`) so CI fails correctly, then tears the
stack down. GitLab runs this via the `e2e` job in `.gitlab-ci.yml`.

In external mode (`E2E_HTTP_BASE_URL` set), a Prism that never becomes ready is a **hard
failure**, not a skip — a wired-but-broken mock must fail CI.

### What runs vs. what skips

The default target is the **contract layer**: HTTP assertions against Prism and BLE GATT
profile validation via Bumble (offline). These run with no emulator and are what CI executes.

The **Maestro UI flows** (`flows/<journey>/*.yaml`) drive the real app and need an Android
emulator + an installed APK (KVM/nested virtualization). They are **not** wired into the
default Pytest run; execute them via `SimulatedDevice.run_flow(...)` under the opt-in `ui`
compose profile sketched in `docker-compose.e2e.yml` (emulator service + `MAESTRO_APP_ID`,
`E2E_BLE_LIVE=1`, `BUMBLE_TRANSPORT=android-netsim`). When `maestro` is absent, any test that
calls `run_flow(...)` should gate on `shutil.which("maestro")` and skip.
