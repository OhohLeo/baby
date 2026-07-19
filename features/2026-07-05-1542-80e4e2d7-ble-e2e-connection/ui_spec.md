---
spec: ui
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# UI Review

> Feature: `2026-07-05-1542-80e4e2d7-ble-e2e-connection` — BLE E2E Connection
> Establishment (ESP32-S3 ↔ Android). **Negotiation confirmation round (round 2):**
> all three round-1 objections have been resolved by `@main` editing `feature.md` §2
> only (no `/contracts` changes, lints clean). The resolved blocks are moved to §3,
> §2 is empty, and §4 Implementation Plan + §5 Commit Plan are now filled. The
> earlier "initial authoring pass" note has been superseded.

## 1. Verdict

**Feasible — Android only, no web.** The contract in `feature.md` (Option A — a
behavioural convention over the existing `Command`/`Status` characteristics in
`/contracts/ble/gatt-profile.yaml`) maps cleanly onto a single BLE central screen
in the Expo app, using only the GATT surface already declared in `/contracts`
(no new characteristics). The three payload tokens — `LINK_READY`, `PING`, `PONG`
— are short `string` payloads and observable directly in both logs and Maestro
text matchers, so the visible “connected / round-trip” confirmation the
acceptance criteria require is achievable with `react-native-paper` text + a
deterministic state machine.

### Key risks (flagged, not blocking — to be resolved in the negotiation round)

1. **BLE library choice — already partly decided by `package.json`.**
   `ui/AGENTS.md`’s “Available libraries” table does **not** list any BLE
   library, but `ui/package.json` already pins **`react-native-ble-plx@^3.5.1`**
   in `dependencies` (alongside `react-native-wifi-reborn`, `react-native-zeroconf`,
   `@react-native-community/netinfo`, `@react-native-async-storage/async-storage`,
   `expo-localization`, `i18n-js`, `zod`, and the gesture/reanimated/worklets
   peers that `ui/AGENTS.md` lists as “removed” — i.e. the AGENTS.md table is
   stale relative to `package.json`). `react-native-ble-manager` and
   `react-native-ble-advertise` are **not** installed.
   - **Recommendation: adopt `react-native-ble-plx@^3.5.1`** (already installed)
     as the single BLE library for this feature — see *BLE Library
     Recommendation* below. This is raised as an **open question** for the
     negotiation round because `ui/AGENTS.md` explicitly says “Do **not**
     introduce new dependencies without an explicit decision”; the fact that
     `ble-plx` is already in `package.json` should be confirmed as intended
     rather than accidental before `@ui` builds on it.

2. **Android-only scope — must NOT render the BLE screen on web.** The BLE
   central APIs are native-only. `react-native-web` is in the project and expo-router
   serves the same routes to web. The connect screen must guard with
   `Platform.OS === 'android'` (and a `Platform.OS === 'ios'` “Android-only”
   placeholder) and never call `react-native-ble-plx` on web. On web, expo-router
   must not 404 on the route — instead render a `react-native-paper` card
   explaining this feature is Android-only. (See *Platform guarding* below.)

3. **Android BLE / Location permission lifecycle.** Android 12+ requires
   `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT` runtime permissions; Android 11 and
   below additionally require `ACCESS_FINE_LOCATION` for BLE scan results. The
   app must request these gracefully, surface denial as a recoverable
   `react-native-paper` state (never crash), and re-request on retry. This needs
   a permission module (likely `expo-permissions`-free, native `PermissionsAndroid`
   — to be decided in the negotiation round since `expo-permissions` is **not**
   in `package.json`).

4. **≤500 ms latency budget for scan→connect→discover.** The feature’s own
   acceptance requires scan, connect, discover, Firmware Revision read,
   `PING` write, and `PONG` notify. Of these, only *connect→discover→first notify*
   is app-observable latency; scan duration is user-perceived wait, not a hard
   budget. `ble-plx` connect + `discoverAllServicesAndCharacteristics` typically
   completes in <500 ms once a device is in scan results; the UI must not stack
   extra work on this hot path. The scan window itself should be a clearly
   labelled “scanning…” state with a spinner, not counted against the 500 ms
   interaction budget.

5. **react-native-paper design-system usage for connect-screen states.** The
   connect screen must present **five** states cleanly: `idle`, `scanning`,
   `connecting`, `connected`, `error` (with a sub-state for `device_not_found`
   and `permission_denied`). All states rendered with react-native-paper
   (`Card`, `Text`, `ActivityIndicator`, `Button`, `Banner` for errors), each
   with an `accessibilityLabel` so Maestro can target them verbatim — see §6.

6. **iOS / web graceful “Android-only” state.** On iOS the BLE central APIs in
   `ble-plx` *do* work, but `feature.md` scopes this feature to Android only
   (the E2E witness is a physical Android phone). For this feature, iOS should
   show the same “Android-only” placeholder as web, to keep the contract surface
   tight and avoid an iOS code path that has no E2E witness.

### Platform guarding (design intent, to be finalized in §4)

- `ui/src/screens/ConnectScreen.tsx` is the only screen that touches `ble-plx`.
  Inside it, bail out early with a `Platform.OS` check that renders a Paper
  `Card` “This feature is Android-only” for `ios` and `web`, returning before
  any `ble-plx` import side-effect.
- `ble-plx` is imported **lazily** inside the Android-only branch (dynamic
  `import()` or a `Platform.OS === 'android'`-gated module) so the web bundle
  never pulls native BLE code.

## 2. Active Objections
> One block per objection, format below. While any are open: set `status: objection_raised`
> in the frontmatter and keep `objection_count` equal to the number of open blocks here.

<!-- template — copy per objection:
- Field: `user.avatar`
  Issue: no `altText`, breaks accessibility / design-system rules.
  Proposal: add `alt_text` (string, ≤128 chars).
  Location: feature.md §2 Shared Contract
  Status: open
-->

No objections — round 1 resolved. All three round-1 objections have been
addressed by `@main` editing `feature.md` §2 (see "Negotiation Round 1
Resolutions" at the bottom of `feature.md`) and are moved to §3 below. The
open questions in §1 (BLE library choice, Android permission module, platform
guarding) are owned by `@ui` for §4 and do not violate `/contracts` or
`feature.md`.

## 3. Resolved Objections
<!-- move a block here (Status: resolved) once feature.md addresses it -->

- Field: `feature.md §2 Connection-Readiness Behaviour step 2 — LINK_READY
  emit-on-connect` (`/contracts/ble/gatt-profile.yaml` Status characteristic
  `notify` + implied `BLE2902` CCCD).
  Resolution: `feature.md` §2 step 2 "**LINK_READY trigger (CCCD-gated)**"
  now pins the emit to **after the central enables the Status CCCD** (the
  `react-native-ble-plx` `monitorCharacteristic` subscription is what writes
  that CCCD), so the Android `monitorCharacteristic` callback reliably
  captures `LINK_READY` and Maestro's `assertVisible text LINK_READY` is
  deterministic. Lifecycle (exactly once per connection, reset on disconnect,
  re-emit on reconnect's first CCCD-enable) is pinned in §2 step 3; the
  disconnect-before-`LINK_READY` discard window is pinned in §2 step 4.
  Location: feature.md §2 Connection-Readiness Behaviour steps 2-4.
  Status: resolved

- Field: `feature.md §2 Connection-Readiness Behaviour steps 4-5 +
  feature.md §4 Acceptance Criteria — PING write trigger`.
  Resolution: `feature.md` §2 step 6 pins the trigger as **user-initiated via
  a "Send PING" control on the Connected screen**, fired after the Firmware
  Revision read and `LINK_READY` observation; the `bleak` witness writes
  programmatically without a UI tap. `feature.md` §4 Acceptance Criteria
  mirrors this ("the user taps 'Send PING'"). The Android state machine in
  §4 and Maestro Flow 2 in §6 both build on this `tapOn 'Send PING'` step.
  Location: feature.md §2 Connection-Readiness Behaviour step 6 + §4
  Acceptance Criteria (PING→PONG row).
  Status: resolved

- Field: `feature.md §2 / contracts/ble/gatt-profile.yaml Firmware Revision
  characteristic (read, format: string) — value not pinned`.
  Resolution: `feature.md` §2 "Firmware Revision" pins the fixed value
  **`baby-fw-1.0.0`** for this feature's E2E witnesses and requires the UI to
  render it as a visible "Firmware Revision: baby-fw-1.0.0" row so Maestro
  text matchers can assert the exact string. §4 below renders that exact row;
  §6 Flow 1 asserts the exact visible text.
  Location: feature.md §2 "Firmware Revision" + §4 Acceptance Criteria
  (Firmware Revision row).
  Status: resolved

## 4. Implementation Plan

Android-only. The BLE connect screen **must not render on web** (and for this
feature also not on iOS — see Platform guarding). All BLE work builds on the
existing `ui/src/services/ble.ts` + `ui/src/hooks/use-ble-scan.ts`
infrastructure, which already wraps `react-native-ble-plx@^3.5.1` (pinned in
`ui/package.json` — the explicit decision to adopt it, recorded in the BLE
Library Recommendation section below). No new dependencies are introduced.

### Files / modules (create / change)

- **`ui/src/constants/ble.ts`** (change) — add a `BLE_PAYLOAD_TOKENS` const
  block holding the three §2 payload strings verbatim:
  ```ts
  export const BLE_PAYLOAD_TOKENS = {
    LINK_READY: 'LINK_READY',
    PING: 'PING',
    PONG: 'PONG',
  } as const;
  export const BLE_FIRMWARE_REVISION_E2E = 'baby-fw-1.0.0';
  ```
  Reused by the service, the hook, the screen, and the Jest mocks so there is
  a single source of truth matching `feature.md` §2 Payload Dictionary.
- **`ui/src/services/ble.ts`** (change) — extend the existing service with:
  - `readFirmwareRevision(deviceId): Promise<string>` —
    `mgr.readCharacteristicForDevice(deviceId, BLE_UUIDS.DEVICE_INFO_SERVICE,
    BLE_UUIDS.FIRMWARE_REVISION_CHARACTERISTIC)` then `atob(value)`. Used as
    the connection-integrity probe (§2 step 5).
  - `writePing(deviceId): Promise<void>` — thin wrapper over the existing
    `sendCommand(deviceId, BLE_PAYLOAD_TOKENS.PING)` (already base64-encodes
    via `btoa`). Named `writePing` so the screen reads intent, not transport.
  - `subscribeStatusTokens(deviceId, onToken): Subscription` — wraps the
    existing `subscribeStatus` but filters/forwards only the two tokens this
    feature cares about (`LINK_READY`, `PONG`); other Status payloads (e.g.
    the wi-fi feature's `CONNECTED:<mode>`) are ignored by this screen. The
    subscription **is** the CCCD-enable that gates `LINK_READY` per §2 step 2.
  - Keep `isBleSupported`, `startScan`, `stopScan`, `connect`, `disconnect`,
    `sendCommand`, `subscribeStatus` intact (no breaking changes to
    `DevicesSheet` / `use-ble-scan`).
- **`ui/src/hooks/use-ble-connection.ts`** (new) — the connect-screen state
  machine. Typed states:
  ```ts
  type ConnectState =
    | { kind: 'idle' }
    | { kind: 'scanning' }
    | { kind: 'deviceNotFound' }
    | { kind: 'connecting' }
    | { kind: 'discovering' }
    | { kind: 'connected'; firmwareRevision: string; linkReady: boolean;
        lastPing: string | null; lastPong: string | null;
        roundTripOk: boolean }
    | { kind: 'error'; reason: 'permission_denied' | 'scan_failed' |
                          'connect_failed' | 'discover_failed' | 'read_failed' };
  ```
  Behaviour: on `startScan` reuses `useBleScan`; on user tapping a found
  device → `connecting` → `connect()` → `discovering` (the existing
  `connect()` already calls `discoverAllServicesAndCharacteristics`) →
  `readFirmwareRevision` → `subscribeStatusTokens` (enables CCCD → device
  emits `LINK_READY`) → `connected` with `linkReady: true` once the token
  arrives. The "Send PING" button calls `writePing` and flips `lastPing`;
  the matching `PONG` token sets `lastPong` + `roundTripOk: true`. Disconnect
  tears down the subscription and returns to `idle`. All transitions are
  synchronous UI updates — no extra network round-trips on the hot path, so
  the connect→discover→first-notify latency stays within the ≤500 ms budget
  (scan wait is labelled, not budgeted).
- **`ui/src/screens/ConnectScreen.tsx`** (new) — the single screen that
  touches `ble-plx`. Platform-guarded (see below). Renders the five states
  with `react-native-paper` components, each carrying an `accessibilityLabel`
  the Maestro flows target verbatim. Visible strings (single source of truth
  for §6):
  - Idle: `Button` accessibilityLabel `Start scan` → "Start scan".
  - Scanning: `ActivityIndicator` + `Text` accessibilityLabel `Scanning` →
    "Scanning…".
  - Connecting/discovering: `ActivityIndicator` + `Text` accessibilityLabel
    `Connecting` → "Connecting…".
  - Device list row: `Text` rendering the advertised name (`baby`), matching
    `contracts/ble/gatt-profile.yaml` `device_name`.
  - Connected: `Text` accessibilityLabel `Connected` → "Connected"; a `Text`
    rendering `LINK_READY` (the §2 Status notify token); a `Text` row
    rendering `Firmware Revision: baby-fw-1.0.0` (the §2 fixed value); a
    `Button` accessibilityLabel `Send PING` → "Send PING" (gated to
    `connected && linkReady`); a `Text` showing the last written `PING`; a
    `Text` showing the received `PONG`; a `Banner` accessibilityLabel
    `Round-trip OK` → "Round-trip OK" once `roundTripOk`; a `Button`
    accessibilityLabel `Disconnect` → "Disconnect".
  - Error: `Banner` accessibilityLabel `Permission required` (for
    `permission_denied`) with a `Button` `Grant permissions`; `Banner`
    accessibilityLabel `Device not found` (for `deviceNotFound`) with a
    `Button` `Retry`; `Banner` accessibilityLabel `Disconnected` (after a
    mid-flow drop).
- **`ui/src/app/connect.tsx`** (new) — expo-router route file (mirrors
  `ui/src/app/index.tsx` / `device-info.tsx` pattern): imports and re-exports
  `ConnectScreen`. Route path `/connect`.
- **`ui/src/components/AppShell.tsx`** (change, minimal) — add a NavRail entry
  `Connect` (accessibilityLabel `Connect`) that routes to `/connect`, gated
  `Platform.OS === 'android'` so the nav entry does not appear on web/iOS.
  No change to existing `Settings` / `Devices` / `About` entries.
- **`ui/src/services/ble-permissions.ts`** (new) — Android runtime permission
  flow using React Native's built-in `PermissionsAndroid` (no
  `expo-permissions` dependency — it is **not** in `package.json` and
  `ui/AGENTS.md` says not to introduce new deps). Requests
  `BLUETOOTH_SCAN` + `BLUETOOTH_CONNECT` on API 31+, and
  `ACCESS_FINE_LOCATION` on API ≤30. Returns a discriminated result
  `{ granted: true } | { granted: false; reason: 'denied' | 'blocked' }` so
  the hook can drive the `permission_denied` error state with a recoverable
  "Grant permissions" re-request.

### Platform guarding

- `ConnectScreen.tsx` early-returns a `react-native-paper` `Card` rendering
  "This feature is Android-only." when `Platform.OS !== 'android'` — before
  any `ble-plx` symbol is referenced. This keeps the web/iOS bundle free of
  native BLE side-effects and satisfies the "must NOT render the BLE screen
  on web" constraint.
- `ble-plx` is imported only inside the Android branch of `ble.ts` /
  `use-ble-connection.ts` (it already is in the existing `ble.ts`), so the
  web bundle never pulls the native module. The existing `isBleSupported()`
  already returns `false` on web.
- The NavRail `Connect` entry is rendered only on Android, so web/iOS users
  never see a dead route (and expo-router still serves `/connect` on web as
  the Android-only placeholder card, no 404).

### Data layer (typed calls)

- `ble.startScan(cb)` / `ble.stopScan()` — already present; reused unchanged
  via `useBleScan`.
- `ble.connect(deviceId)` — already present (calls
  `connectToDevice` + `discoverAllServicesAndCharacteristics`); reused.
- `ble.readFirmwareRevision(deviceId)` — **new**; reads
  `0000180a-0000-1000-8000-00805f9b34fb` / `00002a26-…` from
  `/contracts/ble/gatt-profile.yaml`.
- `ble.subscribeStatusTokens(deviceId, onToken)` — **new**; subscribes to
  `a1b2c3d4-…-5678-9abc-def01234567a` (Status, notify) — this subscription
  write is the CCCD-enable that triggers the device's `LINK_READY` emit per
  §2 step 2.
- `ble.writePing(deviceId)` — **new**; writes `PING` (4-byte ASCII) to
  `a1b2c3d4-…-5678-9abc-def012345679` (Command, write). Exact-byte,
  case-sensitive per §2 Matching Semantics.
- `ble.disconnect(deviceId)` — already present; reused.
- No HTTP / `api.ts` changes — this feature is BLE-only (§2 Transport).

### State & UX (loading / error / empty, ≤500 ms budget)

- **Loading**: `scanning` → Paper `ActivityIndicator` + "Scanning…"
  (labelled wait, not counted against the budget); `connecting`/`discovering`
  → `ActivityIndicator` + "Connecting…". The connect→discover→first-notify
  path runs no extra app work beyond the `ble-plx` calls, so the ≤500 ms
  interaction budget holds.
- **Empty**: scan window elapses with no `baby` row → `deviceNotFound` state
  → Paper `Banner` "Device not found" + `Retry` button (re-runs scan).
- **Error**: permission denial → `permission_denied` Banner with `Grant
  permissions`; connect/discover/read failure → generic error Banner with
  `Retry`; mid-flow disconnect → `Disconnected` Banner and return to `idle`.
  No hard crashes anywhere on the error paths (acceptance criterion).
- **Success**: `connected` Card shows `LINK_READY`, `Firmware Revision:
  baby-fw-1.0.0`, the `Send PING` button, and after the round-trip the `PONG`
  row + `Round-trip OK` Banner.

### Tests (Jest specs + mocks)

- **`ui/src/services/__tests__/ble.test.ts`** (extend) — add cases for
  `readFirmwareRevision` (mock `ble-plx` `Device.readCharacteristicForDevice`
  returning base64 `baby-fw-1.0.0`), `writePing` (mock
  `writeCharacteristicWithResponseForDevice`, assert the base64-decoded
  payload is exactly the 4 bytes `PING`), and `subscribeStatusTokens`
  (mock `monitorCharacteristicForDevice`, emit a base64 `LINK_READY` then
  `PONG` then a non-token string like `CONNECTED:wifi`, assert only
  `LINK_READY`/`PONG` are forwarded — collision-avoidance check per §2).
- **`ui/src/hooks/__tests__/use-ble-connection.test.ts`** (new) — drive the
  state machine through `idle → scanning → connecting → discovering →
  connected (linkReady) → round-trip Ok` using a `ble-plx` mock, and through
  the `deviceNotFound` / `permission_denied` / `connect_failed` error paths.
- **`ui/src/screens/__tests__/ConnectScreen.test.tsx`** (new) — render the
  screen in each state with a mocked hook and assert the visible strings +
  accessibilityLabels the Maestro flow will target (`Start scan`, `Scanning`,
  `Connecting`, `Connected`, `LINK_READY`, `Firmware Revision: baby-fw-1.0.0`,
  `Send PING`, `PING`, `PONG`, `Round-trip OK`, `Disconnect`, `Permission
  required`, `Device not found`, `Disconnected`). Also assert the web/iOS
  early-return renders the "Android-only" card and never imports `ble-plx`.
- Mocks live under `ui/src/services/__tests__/__mocks__/ble-plx.ts` (or
  `jest.mock('react-native-ble-plx', …)` per-test) returning typed
  `Device` stubs; no real native module is loaded under Jest.

## 5. Commit Plan

Ordered, atomic Conventional Commit subjects (≤50 chars), one sentence each:

1. `feat(ble): add PING/LINK_READY payload tokens` — add `BLE_PAYLOAD_TOKENS`
   + `BLE_FIRMWARE_REVISION_E2E` constants to `ui/src/constants/ble.ts`.
2. `feat(ble): read firmware revision + ping write` — extend
   `ui/src/services/ble.ts` with `readFirmwareRevision`, `writePing`,
   `subscribeStatusTokens`.
3. `feat(ble): android runtime permission flow` — add
   `ui/src/services/ble-permissions.ts` using `PermissionsAndroid` (no new
   dep), returning a granted/denied/blocked result.
4. `feat(ui): ble connection state machine hook` — add
   `ui/src/hooks/use-ble-connection.ts` driving the
  idle→scan→connect→discover→connected→round-trip states + error paths.
5. `feat(ui): add connect screen + paper states` — add
   `ui/src/screens/ConnectScreen.tsx` rendering all states with Paper
   components + accessibilityLabels for Maestro.
6. `feat(ui): platform-guard connect route` — add `ui/src/app/connect.tsx`
   route + NavRail `Connect` entry gated to Android; web/iOS get an
   "Android-only" placeholder card (no `ble-plx` import).
7. `test(ui): cover ble service + connect hook` — Jest specs for
   `readFirmwareRevision`/`writePing`/`subscribeStatusTokens` and the
   `use-ble-connection` state machine with a `ble-plx` mock.
8. `test(ui): cover connect screen states` — Jest render specs asserting the
   visible strings + accessibilityLabels for every state and the
   web/iOS early-return.
9. `test(e2e): add ble connect+discover maestro flow` — add
   `ui/tests/e2e/android/flows/01_ble_connect_discover.yaml` driving scan →
   connect → `LINK_READY` → `Firmware Revision: baby-fw-1.0.0`.
10. `test(e2e): add ble ping+pong maestro flow` — add
    `ui/tests/e2e/android/flows/02_ble_ping_pong.yaml` driving the `Send PING`
    tap → `PING` → `PONG` → `Round-trip OK`.
11. `test(e2e): add ble robustness maestro flow` — add
    `ui/tests/e2e/android/flows/03_ble_robustness_and_limits.yaml` covering
    permission denial, scan-timeout `Device not found`, and disconnect
    recovery.

## 6. E2E Test Plan

> Unlike the template’s default (Prism HTTP mocks + Bumble BLE mocks driving the
> web app), **this feature’s Android E2E witness is a Maestro flow on a real
> physical Android phone against a real ESP32-S3 device.** Android BLE central
> mode cannot run on an emulator, and `feature.md` §2 E2E Scope explicitly
> requires a physical phone. There is therefore no Prism/Bumble simulation
> behind these flows; they exercise the real link. The `bleak` witness on the
> firmware side (`esp32-s3/tests/e2e/`) is separate and owned by `@esp32`.
>
> All flows follow the existing Maestro conventions in
> `ui/tests/e2e/android/flows/app.yaml` and `device-connectivity.yaml`: header
> `appId: com.anonymous.ui`, `---`, `launchApp` first step, selectors via
> `accessibilityLabel` (Android `contentDescription`) and exact on-screen text
> matching the `react-native-paper` components’ rendered strings.

### Hardware / environment requirements (call-out)

- **Physical Android phone** (API 23+; API 31+ for the modern BLE permission
  split) running the **real Expo app** built via `expo run:android` (dev client
  or EAS build — `ble-plx` is a native module and cannot run under Expo Go).
- **Real ESP32-S3 device**, powered on, flashed with the feature firmware,
  advertising as `baby` (`contracts/ble/ble/gatt-profile.yaml` `device_name`).
- BLE + Location permissions must be **grantable on first run** (the flow drives
  the system permission dialogs).
- These flows **cannot run under Maestro Cloud** for the BLE portion (no
  physical-device pairing); they are local-physical-device flows only. The
  non-BLE smoke flow (`01_ble_connect_discover.yaml` below includes only the
  connect-screen-rendered guard, which could be Cloud-runnable, but the
  round-trip assertion requires the real device, so the whole suite is
  local-physical.)

### Decision: three separate YAML flows (not folded)

Mirroring the firmware `bleak` suite’s `01_system_ready / 02_nominal_capture /
03_robustness_and_limits` structure keeps the failure surface small and
maps each Maestro flow to one firmware-side witness. Folding them into one
file would make a robustness-flow permission denial mask the nominal
round-trip on a phone where permissions are already granted, and would
make a single flaky permission dialog abort the entire journey. Three
flows, one per journey, each independently runnable with
`maestro test <flow.yaml>`.

### Flow 1 — `ui/tests/e2e/android/flows/01_ble_connect_discover.yaml`
- **Journey**: `01_system_ready/`-style — discoverability + connect + services
  discovered + Firmware Revision read shown.
- **User story**: As a user, I open the connect screen, grant BLE/Location
  permissions, scan, find the `baby` device, tap Connect, and see the device
  connected with its Firmware Revision displayed (the connection-integrity
  probe from `feature.md` §4 Acceptance Criteria).
- **Driver steps**:
  1. `launchApp`
  2. `assertVisible` text `Settings` (sanity — existing screen still renders).
  3. `tapOn` accessibilityLabel `Connect` (NavRail / button to the connect
     screen).
  4. `assertVisible` accessibilityLabel `Connect screen` (Paper Card heading).
  5. On first run, handle the Android BLE permission dialog:
     `tapOn` text `While using the app` (or `Allow`), then the Location dialog
     similarly. Wrapped in a `runFlow` guarded by `isVisible` so re-runs with
     permissions already granted do not fail.
  6. `tapOn` accessibilityLabel `Start scan` (Paper `Button`).
  7. `assertVisible` accessibilityLabel `Scanning` (Paper `ActivityIndicator` +
     `Text`).
  8. `assertVisible` text `baby` (the device row, matching
     `gatt-profile.yaml` `device_name` and `feature.md` §2 Advertising Contract).
  9. `tapOn` text `baby`.
 10. `assertVisible` accessibilityLabel `Connecting`.
 11. `assertVisible` accessibilityLabel `Connected`.
 12. `assertVisible` text `LINK_READY` (the Status notify token from §2 Payload
      Dictionary, rendered in a Paper `Text` after the `monitorCharacteristic`
      subscription enables the CCCD per §2 step 2).
  13. `assertVisible` text `Firmware Revision: baby-fw-1.0.0` (the exact
      visible row string pinned in §2 "Firmware Revision"; Maestro `text:`
      is a full-string regex with IGNORE_CASE so the literal colon match is
      safe).
- **UI assertions**: `Connected` + `LINK_READY` + the exact row
  `Firmware Revision: baby-fw-1.0.0` all visible → acceptance criteria
  "Android app reads Firmware Revision successfully" + "LINK_READY" satisfied
  visibly.
- **Payload-dictionary tie-back**: visible `baby` (advertising contract),
  visible `LINK_READY` (Status notify).

### Flow 2 — `ui/tests/e2e/android/flows/02_ble_ping_pong.yaml`
- **Journey**: `02_nominal_capture/`-style — the PING→PONG round-trip, the
  visible "connected and verified" confirmation.
- **User story**: With the device already connected (or after running Flow 1
  in-line as a setup run), the user taps the "Send PING" control on the
  Connected screen (the user-initiated trigger pinned in §2 step 6), sees
  `PING` written and `PONG` received, and the successful round-trip
  confirmation.
- **Driver steps**:
  1. `launchApp`
  2. Run Flow 1 (`runFlow`) as setup, or assume connected state from a previous
     `runFlow` block; assert `assertVisible` accessibilityLabel `Connected` +
     text `LINK_READY` + text `Firmware Revision: baby-fw-1.0.0` first.
  3. `tapOn` accessibilityLabel `Send PING` (Paper `Button` — the
     user-initiated trigger per §2 step 6; the `bleak` witness writes
     programmatically without this tap).
  4. `assertVisible` text `PING` (Paper `Text` showing the last written
     command).
  5. `assertVisible` text `PONG` (Paper `Text` showing the Status notify ack).
  6. `assertVisible` accessibilityLabel `Round-trip OK` (Paper `Banner` /
     success state).
- **UI assertions**: `PING` written and `PONG` received visibly, plus
  `Round-trip OK` confirmation → acceptance criteria “Android app writes the
  connection-establishment command … and receives the corresponding Status
  notification.”
- **Payload-dictionary tie-back**: `PING` (Command write), `PONG` (Status
  notify).

### Flow 3 — `ui/tests/e2e/android/flows/03_ble_robustness_and_limits.yaml`
- **Journey**: `03_robustness_and_limits/`-style — permission denial + scan
  timeout “device not found” + disconnect recovery.
- **User story**: A user (a) denies BLE/Location permissions and sees a
  recoverable in-app prompt (no crash); (b) when no `baby` device is reachable
  in the scan window, sees a recoverable “device not found” state with retry;
  (c) after a successful connect, disconnects and returns to the
  `disconnected` state with the device resuming advertising.
- **Driver steps** (three sub-journeys, each guarded by its own
  `runScript`/`runFlow` so they can be independently skipped if the device
  state does not support them — e.g. permissions already granted):
  1. `launchApp`.
  2. **Permission denial sub-flow** (only runnable on a fresh install / after
     adb-resetting permissions): tap `Connect`, tap `Deny` on the BLE dialog
     and `Deny` on the Location dialog, then
     `assertVisible` accessibilityLabel `Permission required` (Paper `Banner`)
     and `tapOn` accessibilityLabel `Grant permissions` to re-open the system
     flow. Assert no crash (`assertVisible` `Settings` still reachable via
     back).
  3. **Scan-timeout sub-flow**: turn the ESP32-S3 off (manual step — annotated
     as a `# MANUAL: power off the ESP32-S3` comment in the YAML), tap
     `Start scan`, `assertVisible` `Scanning`, wait for the scan window to
     elapse, then `assertVisible` accessibilityLabel `Device not found` +
     `tapOn` accessibilityLabel `Retry`.
  4. **Disconnect sub-flow**: power the ESP32-S3 back on (`# MANUAL`), run
     Flow 1 in-line to reach `Connected`, then `tapOn` accessibilityLabel
     `Disconnect`, `assertVisible` accessibilityLabel `Disconnected`, and
     `assertVisible` text `baby` is again discoverable after the device
     resumes advertising (poll with Maestro’s `extendedWaitUntil` for up to
     ~10 s).
- **UI assertions**: `Permission required`, `Device not found`, `Disconnected`
  Paper states all render and recover → acceptance criteria “handles BLE/Location
  permission denial gracefully”, “handles ‘device not found’ within the scan
  window”, “On disconnect … app returns to ‘disconnected’.”
- **Payload-dictionary tie-back**: `baby` (re-discoverable after disconnect);
  no `PING`/`PONG`/`LINK_READY` on the error paths.
- **Note**: the scan-timeout and disconnect sub-flows contain `# MANUAL:`
  comments because they require physically toggling the ESP32-S3 power; the
  flow is still runnable end-to-end by an operator following the comments.
  This is called out so `@e2e-android` (which owns these flows during
  implementation) can decide whether to split the manual steps out.

## BLE Library Recommendation

**Adopt `react-native-ble-plx@^3.5.1`** (already present in `ui/package.json`
`dependencies`).

Why, vs `react-native-ble-manager`:

- **Already installed.** `react-native-ble-plx@^3.5.1` is pinned in
  `ui/package.json`; `react-native-ble-manager` is **not**. `ui/AGENTS.md`
  says not to introduce new dependencies without an explicit decision — picking
  `ble-plx` doubles as that explicit decision in §4. Picking `ble-manager`
  would require installing a second, overlapping BLE library.
- **API fit for the contract.** `ble-plx` exposes
  `connectToDevice`, `discoverAllServicesAndCharacteristicsForDevice`,
  `readCharacteristic` (for Firmware Revision), `writeCharacteristic` (for
  `PING`), and `monitorCharacteristic` (for the `LINK_READY` / `PONG` Status
  notifications) as a single typed Promise/RxJS-style flow — exactly the
  scan→connect→discover→read→write→notify journey in `feature.md` §2.
- **Reference example alignment.** `ui/examples/BleRTKSample/` (referenced in
  `feature.md` §3 Verdict) is the connection/discovery blueprint and uses
  `react-native-ble-plx`; matching it minimizes the learning curve.
- **TypeScript / strict friendliness.** `ble-plx` ships its own TS types and
  is the cleaner fit for the `strict`-TS project; `ble-manager` types are
  community-maintained.

This recommendation is raised as an **open question** in §1 (not a formal
objection — it does not violate `/contracts`). `@ui` will lock it in §4
Implementation Plan once the negotiation round confirms the library choice.

## Examples

> The example directories below are referenced by `feature.md` §3 Verdict as
> blueprints. `@ui` will read them directly during the implementation phase.

- `ui/examples/expo-ble-scan-advertise-example/App.js` — Android BLE scanning +
  permissions lifecycle using `react-native-ble-manager` +
  `react-native-ble-advertise`. **Primary scanning / Android-permission-lifecycle
  blueprint** (note: uses `ble-manager`, not `ble-plx`; consult for the
  permission flow / scan loop pattern only, not the connection API).
- `ui/examples/BleRTKSample/` (`src/`) — `react-native-ble-plx`-based BLE
  central workflow: scan → connect → `discoverAllServicesAndCharacteristics`
  → read / write / notify. **Primary connection / discovery / round-trip
  blueprint** — the API shapes that `@ui` will use in `ui/src/services/ble.ts`
  come from here.
- `ui/examples/BLEColorSimulator/RandomColorBleServer` — Swift `CBPeripheralManager`
  example (iOS peripheral side). **Context only** for understanding what the
  ESP32-S3 is emulating (advertiser + GATT server notifying on a write);
  `@ui` does not implement the peripheral side.
- Expo blog post — *“How to build a Bluetooth Low Energy powered Expo app”*
  (https://expo.dev/blog/how-to-build-a-bluetooth-low-energy-powered-expo-app).
  **Prose reference** for the Android BLE central pattern (permissions → scan →
  connect → discover). Not fetched in this authoring pass per instructions;
  cited by URL as background for the §4 implementation plan.