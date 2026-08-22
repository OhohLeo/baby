# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

`baby` is an IoT monorepo: an **ESP32-S3 firmware** (`esp32-s3/`, PlatformIO + Arduino) and an **Expo / React Native app** (`ui/`, TypeScript, expo-router) developed together around a shared firmware↔app contract. Yarn 4 workspaces: `ui`, `contracts`, `ui/tests/e2e/web`.

**Read `AGENTS.md` first** — it is the canonical source for the feature workflow (blackboard negotiation), the status state machine, file ownership, and branch naming. Per-domain rules live in `esp32-s3/AGENTS.md` and `ui/AGENTS.md` (+ `ui/CONVENTIONS.md` for code style, enforced by tooling).

## Commands

### Build / run
```bash
./build.sh                      # build both artifacts (ui APK, then esp32-s3 firmware)
./build.sh ui|esp32-s3          # build one; add --deploy to adb-install / flash
./build.sh esp32-s3 --deploy -c OV2640 -p /dev/ttyUSB0   # camera/port overrides
./build.sh esp32-s3 --deploy --enable-usb-msc            # + share the SD card over USB MSC
                                # (also on deploy.sh; builds USB-OTG, needs the NATIVE USB port)
./run.sh start [--build --logs] # UI + mock API via docker compose; ./run.sh stop [--clean]
```

### Lint / check
```bash
yarn lint                       # root: ui lint + contracts lint
cd ui && yarn run check         # format:check + lint + typecheck + dup (jscpd) + knip — pre-commit gate
cd contracts && yarn lint       # spectral (OpenAPI) + ajv (BLE GATT schema)
cd esp32-s3 && ./test.sh lint   # pio check, fails on HIGH defects
```

### Tests
```bash
./tests.sh e2e web                      # Playwright (dockerized, Prism mock)
./tests.sh e2e web tests/app.spec.ts:4  # single web test by path:line (or grep pattern)
./tests.sh e2e android                  # Maestro flows, needs ADB device (SKIP_HARDWARE_E2E=1 to skip)
./tests.sh e2e android hotspot         # phone-hotspot + photo journey (ESP32 hardware + phone)
./tests.sh e2e esp32 [simulate|real]    # Wokwi-serial / bleak real-hardware E2E
cd esp32-s3 && ./test.sh all            # firmware build + lint (CI gate)
```

PlatformIO envs: `wokwi` (simulator), `realhw` (default hardware), `realhw_ov3660`. Wokwi needs `WOKWI_CLI_TOKEN` (see `.env.example`).

## Architecture

- **The contract is the seam.** `contracts/` holds the machine-readable firmware↔app contract: `contracts/http/openapi.yaml` (linted with spectral, mocked with `prism`) and `contracts/ble/gatt-profile.yaml` (validated by ajv against `gatt-schema.json`). The web E2E stack runs the app against the Prism mock of this contract — change the contract, and both firmware and app sides must follow.
- **Blackboard negotiation.** Each feature lives on a `features/<YYYY-MM-DD-HHmm>-<8hex>-<slug>` branch, coordinated through `features/<feature-name>/`: `feature.md` (high-level requirements only), `esp32_spec.md` / `ui_spec.md` (all technical detail + objections, owned by their domain), and `negotiation.log` (append-only implementation issue log). Status frontmatter drives the state machine: `under_review → objection_raised → … → agreed → validated`. Each role writes **only its own file**.
- **Firmware** (`esp32-s3/`): single `src/main.cpp` entry, `lib/` modules, `tests/{unit,e2e}`. Camera board with BLE + Wi-Fi transports (STA, or joining a phone hotspot). Caution: Wi-Fi/BLE coexistence is a known constraint — Wi-Fi TCP starves while BLE is connected.
- **App** (`ui/`): expo-router routes in `src/app/`, `react-native-paper` is the design system, `zustand` + `react-native-mmkv` for state. **Intentionally minimal dependencies** — do not add libraries without an explicit decision (`ui/AGENTS.md` lists what's allowed and what was deliberately removed). Platform variants via `name.tsx` / `name.web.tsx`. Path alias `@/*` → `src/*`.
- **E2E ownership**: `ui/tests/e2e/web/` (Playwright) and `ui/tests/e2e/android/` (Maestro flows; release APK, English per-app locale, no testIDs). Everything dockerized reproduces identically in CI (Gitea Actions).
- `.opencode/` contains a parallel OpenCode orchestrator (agents + skills) — reference material for the workflow, not something Claude Code runs.

## Conventions that bite

- `feature.md` must contain **no technical details** (no pin numbers, API names, types) — those belong in the `*_spec.md` files.
- Use context7 to verify Expo/RN/library APIs against installed versions before writing UI code; Expo SDK majors shift APIs.
- Branch names are CI-validated; generate the prefix with
  `python3 -c "import datetime, uuid; print(f'{datetime.datetime.now():%Y-%m-%d-%H%M}-{uuid.uuid4().hex[:8]}')"`.
