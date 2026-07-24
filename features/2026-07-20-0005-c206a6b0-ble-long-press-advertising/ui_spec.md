---
id: 2026-07-20-0005-c206a6b0-ble-long-press-advertising
title: Long-press photo button opens time-boxed BLE advertising window — UI Review
status: agreed
objection_count: 0
created: 2026-07-20
spec: ui
---

# UI Review

## 1. Verdict

**N/A — no UI work required.**

This is a firmware-only feature. `feature.md` §2 *Shared Contract* explicitly states that
Phase 1 introduces **no new GATT characteristics, no new payloads, and no changes** to
`/contracts/ble/gatt-profile.yaml`. The on-wire contract the app already implements
(`Command` write + `Status` notify on the Baby Control service, with the existing
`PROV` / `START_SOFTAP` / `HOTSPOT` / `TRANSFER_COMPLETE` command set) is unchanged. The
"BLE advertising window" is a device-side lifecycle behavior that is invisible on the wire:
the app still scans, connects, sends commands, and receives Status notifies exactly as
today. The app's existing BLE connection code (`ui/src/services/ble.ts`, `ui/src/app/connect.tsx`, `ui/src/services/connection-manager.ts`, `ui/src/screens/ConnectScreen.tsx`) needs no modification, no new screens, no new components, and no new tests for Phase 1.

## 2. Active Objections

None.

> No UI-blocking concerns found. The app's connect flow is short (seconds),
> user-initiated, and does not assume indefinite advertising. The 2-minute
> long-press window is a device-side constant the app is neither aware of nor
> impacted by in Phase 1 — see §3 and §8 for an informational-only UX note.

## 3. Resolved Objections

None raised.

## 4. Implementation Plan

None — firmware-only feature, no UI code change in Phase 1.

> **Deferred (Phase 2 candidate, NOT Phase 1):** A future phase may add an in-app
> guidance notice telling the user that after a long-press wake they have a
> limited window (e.g. "≈ 2 minutes") in which to initiate `Connect` before the
> device returns to deep sleep. This requires no contract change but should be
> scoped as its own feature once the firmware timing constants are stable, and
> must respect the ≤500 ms latency budget (a static `Banner`/`Text` component
> from `react-native-paper` is sufficient — no new data fetch). Out of scope
> here.

## 5. Commit Plan

None for Phase 1.

> No `ui/` commits produced by `implement-feature` for this feature. All
> implementation commits land under `esp32-s3/`.

## 6. E2E Test Plan

None for Phase 1.

The BLE contract is unchanged, so the existing Playwright (web) and Maestro
(Android) flows under `ui/tests/e2e/web/` and `ui/tests/e2e/android/` remain
valid without modification. They exercise the same `PROV`/`START_SOFTAP`/
`HOTSPOT`/`TRANSFER_COMPLETE` paths the firmware still serves after the
activity-promotion triggered by the first app-level command.

**Recommended regression re-run** (no new tests to author; just confirm green
status post-implementation):

- `ui/tests/e2e/web/` — Playwright flows against the Expo web build with the
  Prism HTTP mock driven from `/contracts/http/openapi.yaml`. These drive the
  connect → `PROV`/`START_SOFTAP` → `IP_READY` → health-check path that
  `connection-manager.ts` already implements.
- `ui/tests/e2e/android/` — Maestro flows against the Expo Android app, which
  exercise the same `BLE_COMMANDS.*` paths via `ble.sendCommand`.

The `e2e-feature` skill is **not** invoked as an authoring step for this
feature; the existing flows are merely re-executed post-merge to confirm no
regression.

## 7. Examples

N/A for Phase 1 — no UI work.

> For reference (not required by this feature), the app's existing
> BLE/provisioning examples live under `ui/examples/`:
> - `ui/examples/BLEColorSimulator/` — scan + connect + GATT read/write demo.
> - `ui/examples/BleRTKSample/` — Realtek BLE sample (reference only).
> - `ui/examples/expo-ble-scan-advertise-example/` — Expo BLE scan/advertise
>   starter.
>
> None of these are imported by production code; they are study material. The
> actual production BLE path used by `ConnectScreen.tsx` is in
> `ui/src/services/ble.ts` (lines 60–80: `connect`, `sendCommand`) and
> `ui/src/services/connection-manager.ts` (lines 10–93: full `connect` flow).

## 8. Risks & Mitigations

- **Risk:** A user wakes the device by long-press but takes longer than 2 minutes
  to initiate the `Connect` action in the app → the device returns to deep
  sleep before `ble.connect` (`ui/src/services/ble.ts:60`) can succeed.
  - **Phase 1 Mitigation:** Informational only — the user docs / onboarding copy
    (not part of `/contracts` and not part of this feature's UI work) should
    mention that long-press wake gives a limited window. No app code change in
    Phase 1. The existing connect flow surfaces a clear error
    (`connection-manager.ts:87-91` sets `phase: 'error'`) if the connect fails
    because the device has already gone back to sleep, which is acceptable
    behavior.
  - **Deferred Phase 2 mitigation:** An in-app `Banner` (≤500 ms latency, no
    data fetch) guiding the user to connect promptly after long-press wake.

- **Risk:** App assumes the device advertises indefinitely and a slow user
  flow silently times out.
  - **Mitigation:** Confirmed not the case. The connect flow is short and
    user-initiated: `ConnectScreen.tsx` → `connection-manager.connect` →
    `ble.connect` (single GATT connect) → `sendCommand` → wait for `IP_READY`
    with a 10 s internal timeout (`connection-manager.ts:49`). The only waiting
    is *after* the GATT connect succeeds, by which point the device has already
    been promoted to normal connectivity mode (any non-`PING`/non-`PONG`
    command promotes it — feature.md §2 *Behavior / Activity promotion*). No
    indefinite-advertising assumption in the app.

- **Risk:** The activity-promotion rule (`PING`/`PONG` do not promote) breaks
  existing app behavior that relies on `PING` heartbeats.
  - **Mitigation:** No app-side break. The app's only heartbeat consumer is
    `subscribeStatusTokens` (`ble.ts:117-125`), which listens for `LINK_READY`
    / `PONG` but does not rely on the device staying awake on `PING` alone. The
    first real app-level command (`PROV`, `START_SOFTAP`, `HOTSPOT`, or
    `TRANSFER_COMPLETE`) is always issued within seconds of connect via
    `connection-manager.connect` (lines 32–40), which promotes the device well
    within the 2-minute window.

- **Risk:** The photo-wake path (short press → capture → connectivity) is
  coupled to the long-press path.
  - **Mitigation:** Not coupled. Photo arrival is an HTTP-side event, not a BLE
  one, and the app does not branch on wake source. The BLE command set and
  Status notify payloads are identical for both wake paths.