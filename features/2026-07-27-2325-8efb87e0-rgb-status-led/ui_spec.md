---
id: 2026-07-27-2325-8efb87e0-rgb-status-led
title: RGB status indicator LED for ESP32-S3 device lifecycle — UI Review
status: agreed
objection_count: 0
created: 2026-07-27
spec: ui
---

# UI Review

## 0. Verdict

**N/A — device-only feature.** No app-visible behavior is introduced, and the
firmware↔app contract is unchanged, so this UI review has nothing to find.

Rationale:

- `feature.md` §1 *Summary* and §2 *Scope* state explicitly that the RGB LED is
  a **device-only** visual side-effect: it lives entirely on the ESP32-S3 and is
  **not** observable by the mobile app. The app has no light sensor, no
  camera-pointed-at-the-LED feedback, and no new telemetry describing it.
- `feature.md` §2 *Transport* / *Data Schema* confirm there is **no contract
  change**: no new GATT characteristics, UUIDs, services, `format` values,
  Command opcodes, or Status tokens, and no new HTTP paths/schema. The LED
  mirrors device states (boot self-test, BLE advertising/connected, Command
  write, deep-sleep) that the app already observes through the existing surfaces
  in `/contracts/ble/gatt-profile.yaml` (Device Information, Baby Control
  service: `Command` write, `Status` notify, `Log Control`, `Log Stream`).
- Confirming against `/contracts/ble/gatt-profile.yaml`: the LED's blue "BLE
  advertising / connected" states correspond to the existing advertising/connect
  lifecycle the app already reacts to; the white "Command write feedback" rides
  on the existing `Command` characteristic (`a1b2c3d4-…679`); the magenta
  "deep-sleep fade" rides on the existing `GOING_TO_SLEEP` `Status` token
  (`a1b2c3d4-…67a`, already handled by the app per
  `features/2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status/ui_spec.md`).
  None of these surfaces is touched by this feature.
- Consequently the mobile app is **not modified**: no new screen, route, hook,
  service, store, icon, i18n key, accessibility label, notification, or E2E
  flow. No UX flow is broken and no latency is added (the app never touches the
  LED).

## 1. UI Feasibility Analysis

Nothing to analyze. The feature adds no requirement on the Expo/React-Native
app, imposes no UX or design-system constraint, and adds no work that could
approach the ≤500 ms latency budget — the app is uninvolved.

## 2. Active Objections

No active objections.

Reviewed `feature.md` §1–§5 for anything that implicates the app and found none:

- No new or modified GATT characteristics, opcodes, or Status tokens
  (`/contracts/ble/gatt-profile.yaml` is unchanged and still normative).
- No new or modified HTTP endpoints or schema (`/contracts/http/openapi.yaml`
  is unchanged).
- No app-visible state, telemetry, or control surface introduced by the LED.
- No UX flow, accessibility label, i18n key, or notification semantics affected.
- The BLE behavioral surfaces the LED mirrors (advertising, connect, Command
  write, `GOING_TO_SLEEP`) are all already handled by the app from prior
  features; nothing about them changes here.

Frontmatter `status: agreed`, `objection_count: 0`.

## 3. UI Implementation Notes

None. The mobile app is unchanged by this feature:

- No screens (under `ui/src/app/`) are added or modified.
- No hooks (under `ui/src/hooks/`) are added or modified.
- No services (`ui/src/services/ble.ts`, `ui/src/services/api.ts`) are added or
  modified.
- No stores (`ui/src/stores/`) are added or modified.
- No components (under `ui/src/components/`) are added or modified — including
  `ConnectionIcons` (the device-state icon tile) and `NotificationCenter`.
- No BLE commands, opcodes, or Status token handling changes in
  `ui/src/services/ble.ts` or `ui/src/constants/ble.ts`.
- No icons (`ui/src/constants/icons.ts` `ICON_MAP`), i18n keys
  (`ui/src/i18n/translations/`), or accessibility labels are added.
- No transient toast (`ToastHost`) or persistent panel entry is added.
- No new dependency is required (and none would be permitted for a no-op UI
  change per `ui/AGENTS.md`).

## 4. Implementation Plan

N/A — device-only feature; no UI implementation.

## 5. Commit Plan

N/A — device-only feature; no UI commits.

## 6. E2E Test Plan

N/A for the UI. The relevant E2E validation for this feature is on the device
side (see `esp32_spec.md` §6) — the LED visuals are not observable from the app.

Existing UI E2E suites under `ui/tests/e2e/web/` (Playwright) and
`ui/tests/e2e/android/` (Maestro) should continue to pass unchanged, because the
app's behavior and the BLE/HTTP contract are unchanged. Specifically, the
connect → idle → `GOING_TO_SLEEP` → `SLEEPING` transition flow validated by
`features/2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status/ui_spec.md`
§6 still behaves identically — the device now *also* fades an LED to magenta
during that same `GOING_TO_SLEEP` window, but the app cannot see it and its
assertions (Zzz icon, `'sleeping'` panel entry, no further `PING`, clean
disconnect) are unaffected.

## 7. Examples

No UI examples apply to this device-only feature. The app contains reusable
BLE-state surfaces that *consumers* of similar device-state mirrors could study
(`ui/src/components/ConnectionIcons.tsx`, `ui/src/services/ble.ts`,
`ui/src/hooks/useDeviceBleSession.ts`, the prior
`features/2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status/ui_spec.md`
§7), but none of them is modified or extended by this feature. The
`ui/examples/` directory (BLE color simulator, BLE RTK sample, Expo BLE
scan/advertise) is likewise unrelated.