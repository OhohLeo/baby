---
spec: ui
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# UI Review — Exclusive Low/High energy modes (BLE ⇄ Wi-Fi switch)

## 1. Verdict

**Frontend-feasible, no objections.** The contract adds no wire surface: energy
mode is an app-side label over the committed `SWITCH:<kind>` / `SWITCHING:` /
`SWITCH_FAILED:` / `TRANSPORT:<kind>` BLE tokens, `POST /transport`, `START_AP`
and `GET /status` (all already in `/contracts/ble/gatt-profile.yaml` and
`/contracts/http/openapi.yaml`). This feature **supersedes the unimplemented app
half** of `core-affinity-split`: the transport-agnostic command dispatcher
(`services/commands.ts` / `activeTransportOf`), `services/status-diff.ts`,
`services/status-handler.ts` and `use-status-poll.ts` from that spec's §4 are
**DROPPED** — the hard mode split makes per-action dispatch trivial (Low ⇒ BLE
writer, High ⇒ HTTP caller) and the existing 20 s `/status` poll in
`useSoftApJoin` is the only High-mode heartbeat needed. What is **REUSED** from
that spec: the §4.1 additive typing approach, the §4.4 single-icon + 1 Hz
opacity blink (RN `Animated`, reduced-motion fallback — `react-native-reanimated`
stays removed), and the `expectingBleTeardown` idea (realised here as the
`device.energySwitch` field read through a ref — no separate flag).

Key model facts the implementation encodes:

- **Low energy** ⇔ BLE-only: capture (`CAPTURE` → `PHOTO:<id>`) + status
  notifications; photo preview impossible — the Photos screen says "Switch to
  High energy to view photos".
- **High energy** ⇔ HTTP-only: `POST /capture` + `GET /photos/{id}` preview.
  No BLE central; per the broadened exclusivity invariant
  (gatt-profile.yaml Command block) the device tears BLE down on EVERY Wi-Fi
  bring-up, so the app treats the BLE drop as expected whenever a High switch
  is in flight or High is established.
- **Platform reach:** Android High prefers the device hotspot (SoftAP) via the
  existing `useSoftApJoin` machinery; on failure a Paper Dialog offers
  *Retry hotspot / Use home Wi-Fi / Cancel*. Web (and iOS) are STA-only —
  gated by the existing `isLocalNetworkJoinSupported()`
  (`src/services/network-binding.ts`), which already answers `false` off
  Android ≥ API 29.
- **Wi-Fi-added devices** (mDNS/manual host, `transport === 'wifi'`) are High
  from the start and can never go Low (no BLE identity in the app): the Low
  segment is disabled with an explanatory hint.
- **Failed switches are surfaced, never silent**: `energySwitch:
  {target, state:'failed'}` drives the Settings dialog / inline error; the
  device reverts per the switch contract.

## 2. Active Objections

> **None.** The wire contract is committed and validated; everything below is
> app-side. Accepted trade-offs (recorded, not objections):
> - Low does not persist across a reboot when home-Wi-Fi credentials are
>   stored — boot rejoin wins; the app reconciles via the U8 one-shot
>   `GET /status` probe when BLE connect fails for a Low device.
> - A hotspot idle timeout (device leaves High on its own) is surfaced through
>   the same `energySwitch: failed(high)` path as a failed switch — the dialog
>   doubles as the "offer to switch back" affordance.
> - The STA confirm probe (`GET http://baby.local/status`) requires the phone
>   and device to share a LAN with working mDNS; on failure the switch is
>   marked failed and the user can retry — no stranding.

## 3. Resolved Objections

None raised this round.

## 4. Implementation Plan

All paths under `ui/src/`. NO new dependencies; react-native-paper components;
`@/*` imports; strict TS.

### 4.1 Types & persistence (U1)

- `types/device.ts`:
  ```ts
  export type EnergyMode = 'low' | 'high';
  export type EnergySwitch = { target: EnergyMode; state: 'switching' | 'failed' };
  interface Device {
    …
    energyMode?: EnergyMode;      // always populated by normalizeDevice
    energySwitch?: EnergySwitch;  // in-flight / failed switch; cleared on success
  }
  ```
- `utils/device-helpers.ts` `normalizeDevice`: **both fields added to the
  field-by-field rebuild** (the :53-56 comment documents exactly this silent-drop
  bug for `apJoinState`). Migration default lives here so it covers storage
  load, `addDevice` and every `updateDevice` in one place:
  `energyMode: raw.energyMode ?? (raw.transport === 'wifi' ? 'high' : 'low')`.
- `hooks/use-devices.ts` load path: `energySwitch: undefined` joins the
  per-session reset block (`paired/connected/btState/wifiState`) — a switch in
  flight never survives a relaunch (acceptance: "no stuck in-progress state").

### 4.2 Wire plumbing (U2)

- `constants/ble.ts`: `BLE_COMMANDS.SWITCH = (kind: 'ble'|'wifi') =>
  'SWITCH:'+kind`; `BLE_PAYLOAD_TOKENS.SWITCHING` / `.SWITCH_FAILED`. New
  UI-owned budgets:
  - `ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS` / `_RETRY_DELAYS_MS` (~60 s wall —
    covers the firmware's bounded STA join with stored credentials + mDNS
    registration),
  - `ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS = 3` (paired with the existing
    `SOFTAP_BLE_RECONNECT_DELAY_MS` between attempts — inside the device's
    ≤30 s wifi→ble central-connect window),
  - `BOOT_STATUS_PROBE_TIMEOUT_MS = 3_000` (U8 single-attempt probe).
- `services/ble.ts`: `switchTransport(deviceId, kind)` writer (pattern:
  `capturePhoto`); `subscribeStatusTokens` allowlist forwards `SWITCHING:` /
  `SWITCH_FAILED:` prefixes. The allowlist exists ONCE — the Web Bluetooth arm
  shares it via `subscribeStatus → subscribeStatusWeb` (verified: no duplicate
  allowlist in the :567-1286 web section), so both platforms get the tokens.
- `services/http.ts`: `postTransport(target, baseUrl?, options?)` → `POST
  /transport`, Zod-parses `TransportSwitchResult {transport, state}`; outcomes
  returned, not thrown (the `postCapture` pattern — `withHttpRetries` must
  never blind-retry a 409):
  ```ts
  type TransportSwitchOutcome =
    | { kind: 'switching'; transport: 'ble' | 'wifi' }   // 200 state:switching
    | { kind: 'active';    transport: 'ble' | 'wifi' }   // 200 no-op
    | { kind: 'rejected';  error: string }               // 400 / 409 (SWITCH_/CAPTURE_/UPLOAD_IN_PROGRESS)
    | { kind: 'failed' };                                // 503 (device reverted)
  ```
  For `target:'ble'` the 200-then-connection-close is the documented expected
  teardown — the response body settles the call before the close, so no special
  casing is needed at this layer.

### 4.3 `services/transport-switch.ts` (U3, new — pure orchestration, no React)

Deps injected: `{ updateDevice }` (+ `preferHotspot?: boolean` for High).
Failure always lands as `energySwitch: {target, state:'failed'}` via
`updateDevice`; success clears `energySwitch` and sets `energyMode`.

- `switchToHigh(device, {updateDevice, preferHotspot})`:
  - Optimistically sets `energySwitch: {target:'high', state:'switching'}`;
    guards `btState === 'connected'` (else immediate `failed`).
  - `preferHotspot` defaults to `isLocalNetworkJoinSupported()` — this single
    gate correctly forces web AND iOS (and Android < 29) onto the STA path.
  - **SoftAP path** (Android): subscribe `ble.subscribeWifiProvisioning`
    (await `.ready` — the documented CCCD race), write `START_AP`, bound by
    `WIFI_CONNECT_TIMEOUT_MS`. On `WIFI_READY:<ip>` apply
    `connectedDeviceUpdate(ip,'ap')` (sets `ip` + `currentTransport:'wifi_ap'`)
    and hand off — the always-mounted `useSoftApJoin` performs join + verify
    and owns the resolution (§4.5). On `WIFI_FAILED`/timeout → `failed`.
  - **STA path**: `ble.switchTransport(deviceId,'wifi')`; the BLE
    `SWITCHING:wifi` token (session §4.5) mirrors the in-flight state; the
    subsequent BLE drop is expected (the `energySwitch` field IS the
    `expectingBleTeardown` flag, read by the session hook through a ref).
    Bounded confirm: `fetchStatus()` against the default `baby.local` base
    (honours `EXPO_PUBLIC_API_URL` for e2e/Prism) with the
    `ENERGY_SWITCH_STA_CONFIRM_*` budgets via `http-retry.ts`. Success →
    `{connected:true, ip: status.ip, …statusSyncUpdate(status),
    …energyModeHighUpdate()}`; exhaustion → `failed` (a BLE-side
    `SWITCH_FAILED:wifi` — no stored credentials — will already have marked
    it via §4.5's token mapping; idempotent).
- `switchToLow(device, {updateDevice})`:
  - Sets `energySwitch: {target:'low', state:'switching'}`;
    `postTransport('ble', 'http://'+device.ip ?? baby.local)`.
  - `rejected`/`failed` outcome → `failed` (device unchanged). `switching` (or
    no-op `active`) → subsequent HTTP loss is expected (the SoftAP status poll
    is gated off during a Low switch, §4.5). Bounded BLE reconnect: up to
    `ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS` × `connectDevice` (reused from
    `utils/connect-device.ts`, called with `energyMode` pinned to `'low'` so it
    takes the BLE branch and skips the U8 probe), `SOFTAP_BLE_RECONNECT_DELAY_MS`
    apart. Pair success → `{…softApLostUpdate(), energySwitch: undefined}`
    (which now carries `energyMode:'low'`); the session's `LINK_READY` /
    `TRANSPORT:ble` confirm the steady state. Exhaustion → `failed`
    (device reverts to Wi-Fi per contract; app stays High).

### 4.4 `components/EnergyModePicker.tsx` (U4, new)

Clone of `ProvisioningStrategyPicker` structure: Paper `SegmentedButtons`,
optimistic value (`energySwitch.target` shown while switching), `canEdit` gate
(`btState==='connected' || (ip && wifiState==='connected')`).

- Segments **Low / High**; both disabled while `energySwitch?.state ===
  'switching'` (re-entrancy guard — mirrors the firmware 409) or `!canEdit`;
  Low additionally disabled when `device.transport === 'wifi'` with the
  `settings.energyLowUnavailable` hint (Wi-Fi-added device, no BLE identity).
- Switching row: `ActivityIndicator` + `settings.energySwitching{Low,High}`.
- Failure surfaces:
  - `energySwitch === {target:'high', state:'failed'}` AND
    `isLocalNetworkJoinSupported()` → Paper `Portal`+`Dialog`:
    Title `settings.hotspotFailedTitle`, body `settings.hotspotFailedBody`,
    actions **Cancel** (clears `energySwitch`), **Use home Wi-Fi**
    (`switchToHigh(…, {preferHotspot:false})`), **Retry hotspot**
    (`switchToHigh(…, {preferHotspot:true})`). Shown whenever a High switch
    failed on a hotspot-capable platform — Android High is SoftAP-priority by
    model, so no separate "which path was used" bookkeeping is needed.
  - Any other `failed` (Low switch, or High on STA-only platforms) → inline
    error `settings.energySwitchFailed` + OK dismiss; re-selecting a segment
    retries.
- Mounted in `SettingsScreen` between the DeviceCard section and WifiSetup,
  under `SectionLabel` `settings.energyMode`, gated on `device != null`.

### 4.5 Mode-conditional sessions (U5)

- `components/DeviceBleSession.tsx`: `useDeviceBleSession` receives `null`
  when `device.energyMode === 'high'` (no BLE session in High);
  `useSoftApJoin` stays mounted unconditionally. **Deliberate deviation from
  "gate in AppShell":** unmounting the whole `DeviceBleSession` for High
  devices would unmount `useSoftApJoin`, whose cleanup calls
  `releaseLocalNetwork()` — killing the SoftAP binding that High-via-hotspot
  depends on. The AppShell filter (`transport === 'bluetooth'`) is unchanged.
- `hooks/useDeviceBleSession.ts`:
  - **DELETED** the HTTP `fetchStatus` sync effect (former :289-337) — in the
    exclusive model a BLE session never coexists with a reachable HTTP surface.
  - Expected-teardown generalisation: `link-lost` is silent (BLE fields only,
    no `clearedProvisionedState`, no unbind, no notification) when
    `isSoftApRef` (existing `wifi_ap` case) OR `energyMode === 'high'` OR
    `energySwitch === {target:'high', state:'switching'}` — read through a ref
    like `isSoftApRef` so token/HTTP patches don't recycle the session effect.
- `hooks/useSoftApJoin.ts`:
  - `fallBackToBle` no longer silent: it applies `softApLostUpdate()` (now
    including `energyMode:'low'`) **plus `energySwitch: {target:'high',
    state:'failed'}`**, keeps the BLE reconnect nudge (with `energyMode` pinned
    `'low'`). The Settings dialog (§4.4) is the surface — this covers both a
    failed switch and the hotspot idle timeout.
  - Poll-miss counting, `attemptRejoin` and the fallback are **gated off while
    `energySwitch?.target === 'low'`** (ref) — during a Low switch the AP
    vanishing is the expected teardown, owned by `switchToLow`.
  - `probeHealth` success → `…connectedDeviceUpdate(ip,'ap')` +
    `energyModeHighUpdate()` (sets `energyMode:'high'`, clears `energySwitch`,
    drops the stale BLE-connected paint). `probeHealth` failure additionally
    marks `energySwitch: failed(high)` when a High switch is in flight.
  - The 20 s foreground-gated `/status` poll is kept verbatim as the High-mode
    (hotspot) heartbeat; STA High needs none (no idle timeout applies).

### 4.6 Photos + icon (U6)

- `screens/PhotosScreen.tsx`: strict `energyMode` split — the `wifi_ap`
  predicates are deleted:
  - `canCaptureHttp = energyMode==='high' && ip && wifiState==='connected'`;
    `canCaptureBle = energyMode!=='high' && btState==='connected'`.
  - BLE photo subscription mounts only in Low; preview (`canPreview`) only in
    High. Preview states: High-but-unreachable → `photos.waitingForWifi`;
    `photos.needsWifi` / `photos.needsWifiAp` are replaced. Capture hint:
    Low+no BLE → `photos.needsBle`; High+unreachable → `photos.waitingForWifi`.
    **Amended (§4.10): the preview card does not render at all in Low**, so
    there is no Low preview state and `photos.needsHighEnergy` is gone.
- `components/ConnectionIcons.tsx` (rewrite): props become `{device, size?,
  gap?}` (call sites `DeviceCard`, `DeviceRow` updated). **Exactly one**
  transport glyph: Bluetooth in Low (colored by `btState`; `sleeping` keeps the
  sleep glyph; `connecting` keeps the existing blink), Wi-Fi in High (colored
  by `wifiState`; dim `onSurfaceVar` before reachability; `httpRetrying`
  spinner kept beside). While `energySwitch?.state === 'switching'` the
  **target** glyph blinks — existing `Animated.loop` opacity at
  `BLINK_HALF_MS = 500` (1 flash/s, seizure-safe). Reduced motion
  (`AccessibilityInfo.isReduceMotionEnabled()` + `reduceMotionChanged`):
  solid target glyph + small `ActivityIndicator` instead of the blink. a11y
  labels: `settings.energySwitchingLow/High` while switching; existing
  `common.*` labels otherwise.

### 4.7 Single-transport cleanups (U7)

- `utils/connect-device.ts`: branch keyed on `energyMode` (High → HTTP health,
  Low → BLE pair) instead of `transport`.
- `utils/wifi-provisioning.ts`:
  - `applyBleV2StatusToken` learns `SWITCHING:<kind>` / `SWITCH_FAILED:<kind>`
    → `energySwitch` (`wifi`→target `high`, `ble`→target `low`).
  - `softApLostUpdate()` gains `energyMode:'low'` (name kept — the semantics
    are "the device is back on BLE").
  - `deviceNeedsWifiProvisioning` keys on `energyMode !== 'high'` (plus the
    existing BLE-up + idle/ble transport conditions). **Amended (§4.10): it
    now leads on `wifiSetupRequested === true`** — a merely-paired device
    offers no Wi-Fi surface.
  - New `energyModeHighUpdate()`: `{energyMode:'high', energySwitch: undefined,
    btState:'disconnected', paired:false}` — one place encodes "arriving in
    High implies the BLE side is gone" (exclusivity invariant). **Amended
    (§4.10): also clears `wifiSetupRequested`.**
- `components/WifiSetup.tsx`: STA success (`WIFI_READY`) applies
  `energyModeHighUpdate()` with the existing `connectedDeviceUpdate` (HTTP
  verify unchanged); the AP path stays owned by `useSoftApJoin` (which flips
  High on proven reachability, keeping the manual-join UX mounted meanwhile).
  New notice `wifi.switchesToHigh` ("Setting up Wi-Fi switches the device to
  High energy") rendered at the top of the card.
- `components/ProvisioningStrategyPicker.tsx`: `putPrefs` vs `ble.setPref`
  chosen by `energyMode` (High ⇒ HTTP, Low ⇒ BLE), same for `canEdit`.

### 4.8 Boot reconciliation (U8)

In `connectDevice`'s BLE branch: when GATT pair fails for a Low device **and no
energy switch is in flight**, probe `fetchStatus()` once
(`BOOT_STATUS_PROBE_TIMEOUT_MS`, no retries). An answer means the device woke
into High via boot rejoin → apply `statusSyncUpdate(status)` +
`energyModeHighUpdate()` + `{connected:true, ip: status.ip}` and resolve
without error; no answer → the original BLE error path.

### 4.9 i18n (en + fr, object AND `TranslationDictionary`)

Removed dead keys: `settings.transport`, `settings.transportValue`.
Added: `settings.energyMode`, `.energyModeHint`, `.energyLow`, `.energyHigh`,
`.energySwitchingLow`, `.energySwitchingHigh`, `.energySwitchFailed`,
`.energyLowUnavailable`, `.hotspotFailedTitle`, `.hotspotFailedBody`,
`.retryHotspot`, `.useHomeWifi`; `wifi.switchesToHigh`;
`photos.waitingForWifi` (replacing `photos.needsWifi`, `photos.needsWifiAp`).
Amended (§4.10): `photos.needsHighEnergy` is removed (no Low preview card to
carry it) and `wifi.setUpHint` is reworded to name the failed switch.

### 4.10 Amendment — Wi-Fi is manual and High-only; Low Photos is capture-only

Two behaviours from §4.6/§4.7 read as the app deciding for the user, and are
revised here.

**(a) Wi-Fi provisioning never starts on its own.** `deviceNeedsWifiProvisioning`
returning true for *any* BLE-connected Low device mounted `WifiSetup` in two
places (`SettingsScreen`, and the devices sheet right after pairing), and
`WifiSetup`'s mount effect writes `SCAN_WIFI` with no user action — so pairing
over Bluetooth was enough to make the device scan and join Wi-Fi. Wi-Fi belongs
to High energy alone.

- New per-session `Device.wifiSetupRequested?: boolean`, carried through
  `normalizeDevice` and cleared on relaunch in `use-devices.ts` (both drop
  unlisted fields silently — same rule as `energySwitch` / `apJoinState`).
- Raised **only** by `energySwitchFailedUpdate('high')`, which every failure
  path already funnels through (`transport-switch` orchestration, `useSoftApJoin`
  lost-AP / health failure, and the device's own `SWITCH_FAILED:wifi` token —
  `applyBleV2StatusToken` now routes through the same factory). A failed **Low**
  switch does not raise it: there is no Wi-Fi remedy for that.
- Cleared by `energyModeHighUpdate()` (reached High), `softApLostUpdate()` (back
  on BLE), and `markSwitching()` in `transport-switch` (a retry must not leave a
  stale scan under it).
- `deviceNeedsWifiProvisioning` leads on `wifiSetupRequested === true`; the
  BLE-up + idle/ble-transport + not-High conditions stay as sanity guards.
- `DevicesSheet` drops its `WifiSetup` mount entirely — Settings, under the
  energy picker, is the single home for provisioning.
- `EnergyModePicker`: `dismissFailure()` clears `energySwitch` **only** — the
  form is the remedy for the error being dismissed and must outlive it. Tapping
  **Low** while already Low (previously a no-op) is the abandon affordance:
  clears both fields.
- Unchanged: `switchToHigh` remains the first attempt (Android device hotspot,
  web/iOS stored credentials via `SWITCH:wifi`). `WifiSetup` itself needs no
  change — auto-scan-on-mount is correct now that mounting requires an explicit,
  failed High request.

**(b) Low energy Photos is the capture button and nothing else.** The preview
card only ever rendered in Low to explain what Low cannot do. `PhotosScreen`
now renders the card under `isHigh`; `PreviewState` loses `'needsHighEnergy'`.
Kept in Low: the `photos.capture` button (disabled per `canCaptureBle`), its
capturing spinner, `photos.captureFailed`, and the `photos.needsBle` hint that
explains a disabled button. Capture logic is untouched.

## 5. Commit Plan

1. `feat(types): energy mode + switch state on Device` — U1: types,
   `normalizeDevice` passthrough + migration default, load-time
   `energySwitch` reset.
2. `feat(wire): SWITCH plumbing over BLE and HTTP` — U2: constants, BLE
   writer + token forwarding, `postTransport` outcomes.
3. `feat(switch): transport-switch orchestration` — U3:
   `services/transport-switch.ts` + new budgets in `constants/ble.ts`.
4. `feat(session): mode-gated BLE session + SoftAP verdicts` — U5:
   `DeviceBleSession` gating, status-sync deletion, expected teardown,
   `useSoftApJoin` failure surfacing, `wifi-provisioning` helpers (U7 part).
5. `feat(ui): energy mode picker in Settings` — U4: `EnergyModePicker`,
   Settings mount, i18n keys.
6. `feat(photos): strict energy-mode capture/preview` — U6 Photos +
   single-glyph `ConnectionIcons` rewrite + call sites.
7. `feat(cleanup): single-transport predicates` — U7 remainder
   (`connect-device`, `WifiSetup`, `ProvisioningStrategyPicker`) + U8 boot
   reconciliation.

## 6. E2E Test Plan

> Flows under `ui/tests/e2e/` (e2e agent owns them; Prism mocks HTTP from
> `/contracts/http/openapi.yaml`, Bumble mocks BLE from
> `/contracts/ble/gatt-profile.yaml`).

### 01_system_ready/test_energy_mode_visible.py — flows/01_system_ready/energy_mode_visible.yaml
- **User Story**: With a BLE device paired, Settings shows the Energy mode
  control on Low; a Wi-Fi-added device shows High with Low disabled + hint.
- **Simulated state**: Bumble advertises `baby`, Status `TRANSPORT:ble`;
  Prism `GET /status` → `current_transport: wifi_sta` for the Wi-Fi device.
- **Assertions**: segmented control visible; Low selected (BLE device) /
  High selected + `energyLowUnavailable` hint (Wi-Fi device).

### 02_nominal_capture/test_low_energy_capture.py — flows/02_nominal_capture/low_energy_capture.yaml
- **User Story**: In Low, capture works over BLE and the screen offers nothing
  else (amended §4.10 — no preview card at all, rather than a card explaining
  that viewing needs High).
- **Simulated state**: Bumble Status notifies `PHOTO:42` after `CAPTURE`.
- **Assertions**: capture spinner resolves; no preview-card copy on screen
  (`photos.empty` / `photos.waitingForWifi` / `photos.loading` all absent); no
  preview image request hits Prism.

### 02_nominal_capture/test_high_energy_capture_preview.py — flows/02_nominal_capture/high_energy_capture_preview.yaml
- **User Story**: Switch Low→High (STA), capture over HTTP, preview loads.
- **Simulated state**: Bumble acks `SWITCH:wifi` with `SWITCHING:wifi` then
  `TRANSPORT:wifi_sta`; Prism `GET /status` → `wifi_sta` + ip,
  `POST /capture` → `{id: 7}`, `GET /photos/7` → JPEG.
- **Assertions**: Wi-Fi glyph blinks then goes solid; capture button works;
  preview renders; no BLE writes after the switch resolves.

### 02_nominal_capture/test_switch_back_to_low.py — flows/02_nominal_capture/switch_back_to_low.yaml
- **User Story**: High→Low over HTTP; BLE session resumes.
- **Simulated state**: Prism `POST /transport {"transport":"ble"}` → 200
  `{state:"switching"}`; Bumble accepts the reconnect, notifies `LINK_READY`
  + `TRANSPORT:ble`.
- **Assertions**: Bluetooth glyph solid; Low selected; `/status` polling
  stopped (no further Prism hits).

### 03_robustness_and_limits/test_switch_failed_surfaced.py — flows/03_robustness_and_limits/switch_failed_surfaced.yaml
- **User Story**: A failed High switch is surfaced, device stays Low.
- **Simulated state**: Bumble replies `SWITCH_FAILED:wifi` (no stored creds).
- **Assertions**: failure copy (dialog on Android, inline elsewhere) visible;
  Low still selected; control re-enabled (retry possible).

### 03_robustness_and_limits/test_switch_rejected_mid_capture.py — flows/03_robustness_and_limits/switch_rejected_mid_capture.yaml
- **User Story**: Switching to Low during an in-flight capture is rejected
  without changing state.
- **Simulated state**: Prism `POST /transport` → 409
  `{"error":"CAPTURE_IN_PROGRESS"}`.
- **Assertions**: High stays selected, solid Wi-Fi glyph (no blink), inline
  failure copy, retry works after the capture completes.

### 03_robustness_and_limits/test_hotspot_timeout_reflects_low.py — flows/03_robustness_and_limits/hotspot_timeout_low.yaml
- **User Story**: The hotspot dies (idle timeout); the app reflects Low and
  offers to switch back.
- **Simulated state**: Prism `/status` stops answering (2 misses); Bumble
  re-advertises and accepts the reconnect nudge.
- **Assertions**: failure surface shown; Bluetooth glyph returns; Low
  selected after the nudge reconnects.

## Examples

Reference implementations consulted (per `ui/AGENTS.md` the `ui/examples/`
folder holds BLE reference apps):

- `ui/examples/BLEColorSimulator`, `ui/examples/BleRTKSample`,
  `ui/examples/expo-ble-scan-advertise-example` — BLE connect/notify
  lifecycle patterns (mirrored by `services/ble.ts`'s subscribe-before-write
  `ready` discipline that `transport-switch.ts` reuses for `START_AP`).
- Key in-repo exemplars the new code clones:
  - `src/components/ProvisioningStrategyPicker.tsx` — SegmentedButtons +
    optimistic pending + canEdit gate → `EnergyModePicker`.
  - `src/services/http.ts` `postCapture` — returned-outcome error mapping →
    `postTransport`.
  - `src/hooks/useDeviceBleSession.ts` `isSoftApRef` — ref-read session flags
    → the `energySwitch` expected-teardown ref.
  - `src/components/ConnectionIcons.tsx` `Animated.loop` blink →
    reused for the switching blink (with reduced-motion fallback).
