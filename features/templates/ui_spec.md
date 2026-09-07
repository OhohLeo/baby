---
id: <YYYY-MM-DD-HHmm>-<8hex>-<slug>   # equals the branch name minus `features/`
title: <same title as feature.md>
spec: ui
status: under_review   # under_review | objection_raised | agreed
objection_count: 0
---

# UI Review

## 1. Verdict
<Is the proposed contract feasible in the Expo/React-Native app? Key risks, or "No objections.">

## 2. Active Objections
> One block per objection, format below. The frontmatter is the only place the state is written:
> while any block is open, `status: objection_raised` and `objection_count` = the number of open
> blocks. Never restate the status inside this file.

<!-- template — copy per objection:
- Field: `user.avatar`
  Issue: no `altText`, breaks accessibility / design-system rules.
  Proposal: add `alt_text` (string, ≤128 chars).
  Location: feature.md §2 Shared Contract
-->

## 3. Resolved Objections
<!-- move a block here once feature.md addresses it -->

<!-- When no open objections remain: set frontmatter status: agreed, objection_count: 0.
     `./features.sh check` verifies this against feature.md. -->

## 4. Implementation Plan
> Filled by the `ui` agent once §2 objections are resolved, before setting `status: agreed`.
> Describe the frontend work concretely so it can be executed without re-deriving it.
> Respect the constraints: no breaking changes to existing flows, ≤500 ms latency, design system.

- Files / modules: <which files in `ui/src/` get created or changed>
- Data layer: <hooks/services — `ble.ts` / `api.ts` — and the typed calls to add>
- UI surface: <screens/components, React Native Paper / design-system pieces, navigation>
- State & UX: <loading/error/empty states, latency budget ≤500 ms>
- Tests: <jest specs to add, in a `__tests__/` directory colocated with the code under test>

<!-- example:
- Files: ui/src/services/ble.ts (add reader), ui/src/app/device-info.tsx (new screen).
- Data: subscribeDeviceInfo() reads chars 0x2A26/0x2A27 via the BLE service.
- UI: centered RN Paper Card with Firmware / Hardware revision rows.
- Tests: src/screens/__tests__/device-info.test.tsx with a mocked BLE session.
-->

## 5. Commit Plan
> Ordered list of the commits `/feature implement` should produce, each a Conventional Commit
> subject (≤50 chars) plus one sentence on what it contains. Keep commits atomic.

<!-- example:
1. `feat(ble): read firmware & hardware revisions` — add subscribeDeviceInfo() to ble.ts.
2. `feat(ui): add device info screen` — centered RN Paper card rendering both revisions.
3. `test(ui): cover device info screen` — Jest test with mocked BLE revisions.
-->

## 6. E2E Test Plan
> List the full-stack End-to-End tests to add under `ui/tests/e2e/`, organized by user
> journey. These drive the **real Expo app** against a **simulated device** — Prism mocks the
> HTTP side from `contracts/http/openapi.yaml`. Every assertion ties back to `contracts/`.
> Each entry must specify the spec or flow path (Playwright under `ui/tests/e2e/web/tests/`,
> Maestro under `ui/tests/e2e/android/flows/`), the user story it validates, the simulated
> device state (Prism response), and the UI assertions. Use the same journey folders as the
> firmware e2e suite:
> - `01_system_ready/` — boot/ready states and device discoverability
> - `02_nominal_capture/` — standard user workflows
> - `03_robustness_and_limits/` — error states, disconnects, limits
>
> After implementation, run `./tests.sh e2e web` and `./tests.sh e2e android` to validate all
> scenarios. `/feature e2e` drives this end to end.

<!-- example:
### 01_system_ready/test_device_discoverable.py — flows/01_system_ready/device_discoverable.yaml
- **User Story**: App launches and shows the device as discoverable while it advertises.
- **Simulated state**: Prism `GET /health` → ok; the device advertises as `baby`.
- **Assertions**: connect/ready screen visible; no crash.

### 02_nominal_capture/test_upload_photo.py — flows/02_nominal_capture/upload_photo.yaml
- **User Story**: User uploads a photo and sees a success confirmation.
- **Simulated state**: Prism `POST /upload` → 200 `UploadResult`; BLE `Status` notify "READY".
- **Assertions**: success toast visible; filename rendered from the contract example.
-->
