---
spec: ui
id: 2026-07-28-1432-f7d2a91c-smart-wifi-provisioning
title: Smart Wi-Fi configuration over BLE — UI Review
created: 2026-07-28
status: agreed
objection_count: 0
---

# UI Review — Smart Wi-Fi configuration over BLE

## 1. Verdict

**Feasible — no objections (v1 + v2).** The contract in `feature.md` §2 + the normative
`contracts/ble/gatt-profile.yaml` is implementable in the existing Expo /
React-Native app without any new npm dependency, any new design-system token, or
any breaking change to existing flows.

### v2 delta (STATUS / TRANSPORT / prefs / Settings inline)

- Settings mounts `WifiSetup` when BLE is connected and
  `currentTransport === 'idle'` (fallback: `wifiState !== 'connected'`).
- `ble.queryStatus` + `TRANSPORT:` / `PREF:` parsing update Device fields.
- WifiSetup **defaults to device-side `SCAN_WIFI`** (SSID picker + password).
  SoftAP is an explicit “Use device hotspot” CTA — not auto-started from
  host NetInfo. `wifiState` / IP are written only after host `fetchHealth`
  succeeds; `WIFI_FAILED` / health failure clear state and auto-rescan.
- `fetchStatus` / `putPrefs` consume extended OpenAPI schemas once an IP exists.
- ConnectionIcons Wi-Fi glyph only when `wifiState === 'connected'`; DeviceCard
  shows IP only when connected.

- **Design system.** `react-native-paper@^5.15.3` is already the design system
  (`PaperProvider` at `src/app/_layout.tsx:3`). All required primitives already
  ship in it: `Menu` for the SSID dropdown, `TextInput secureTextEntry` for the
  password entry, `Button` for the connect action, and `ActivityIndicator` for
  the scan/connect spinners (the latter is also already imported direct from
  `react-native` in `src/components/DevicesAdd.tsx:2`). No new component, theme
  token, or icon is needed; existing icon imports follow `mapIcon` +
  `@/constants/icons`.
- **Network introspection.** `@react-native-community/netinfo@^12.0.1` is
  already declared in `ui/package.json` (`dependencies`, line 8) and is
  imported nowhere today — the feature activates it for the first time. No new
  npm dependency is introduced (acceptance criterion: "No new npm dependencies").
- **Web Bluetooth path.** The existing `subscribeStatus` in
  `src/services/ble.ts:161` already branches on `Platform.OS === 'web'` and
  routes through `subscribeStatusWeb`, so the provisioning subscription and the
  three new write helpers get the Web Bluetooth transport for free by reusing
  `subscribeStatus` / `sendCommand` — no `.web.ts` platform file, no duplicate
  code path. The `Platform.OS === 'web'` runtime-branch convention established
  throughout `ble.ts` is reused unchanged.
- **Notification center.** The two notification kinds the feature surfaces
  (`connected` / `connection_failed`) already exist in
  `src/stores/notifications-store.ts` (via the `NotificationKind` union consumed
  at `src/utils/connect-device.ts:80,86`). There is **no Snackbar/toast** in this
  app despite the misleading `connectDeviceWithSnackbar` name at
  `src/utils/connect-device.ts:68` — the only result surface is the persisted
  NotificationCenter, so the feature reuses it directly.
- **Accessibility convention.** The repo uses **zero `testID`s** — every
  interactive element is labelled with `accessibilityLabel` (see
  `src/components/DevicesSheet.tsx:81,98,106`). This is required because both
  Maestro's `text:` matcher and Playwright's `getByLabel → aria-label` depend on
  it. Every new interactive element introduced by this feature (`Menu`,
  `TextInput`, `Button`) carries one; no `testID` is added.
- **Performance.** The provisioning flow is on-demand (a single `SCAN_WIFI`
  write, one `NETWORKS:` notify, one `CONNECT` write, a single
  `CONNECTED:` + `WIFI_READY:` pair), plus the existing 2-second-bounded
  `fetchHealth` from `src/services/http.ts:28`. None of these blows the ≤500 ms
  UI latency budget; the only multi-second wait (firmware's ≤10 s Wi-Fi
  association) is gated behind a visible `ActivityIndicator` and a 15 s
  client-side timeout, not a sync UI block.
- **Italianità of the IP hardcode.** `createDeviceFromBle` at
  `src/utils/device-helpers.ts:67` currently hardcodes `ip: '192.168.4.1'`. The
  feature drops that line; `DeviceCard.tsx:28` already conditionally renders
  `device.ip` and gracefully falls back to `'—'`, so leaving `ip` undefined
  until `WIFI_READY:` arrives is a non-breaking change.

I own the cross-platform network-kind branching (native NetInfo vs web
`navigator.connection` / `navigator.onLine`) — `feature.md` §1 is intentionally
mode-silent on the platform split because that decision is a UI-layer concern,
captured in §4 below.

## 2. Active Objections

None. Every feasibility question the UI review needed answered is already
pinned in `feature.md` §2 / `contracts/ble/gatt-profile.yaml`:

- **Single-notification `NETWORKS:` truncation tolerance** —
  `feature.md` §2 "*`NETWORKS:<csv>` formatting*" + gatt-profile.yaml lines
  77-92 say explicitly the body is **truncated to fit exactly one
  notification** and the app MUST tolerate truncation. No pagination of
  chunks is expected; the app does not reassemble a multi-notify stream.
- **`CONNECT:` split on the first `:` only** — `feature.md` §2 parsing rule
  + gatt-profile.yaml lines 43-49 say the writer must NOT escape `:` and the
  device owns the split on the first `:` only; passwords may contain `:`,
  SSIDs may not. The app's `CONNECT:<ssid>:<password>` writer is a plain
  template literal with no escaping.
- **`WIFI_READY:<ip>` first-`:` split** — the only existing `:`-split helper
  in `ble.ts` is `subscribeLogStartRefused` (line 277), which uses
  `payload.startsWith(prefix)` + `payload.slice(prefix.length)` — it does NOT
  split on `:`. The new `subscribeWifiProvisioning` follows the same shape
  (`indexOf(':')` once, take the tail); the existing `parseStatusToken`-style
  helpers all use strict-equality (line 254-258) or string `startsWith`, so
  none of them can wrongly split `WIFI_READY:192.168.4.1` into more than two
  parts. No contract change is needed.
- **Cross-platform network-kind detection** — owned by the UI layer (§4),
  not a contract gap; `feature.md` §1 deliberately leaves the platform split
  to the implementation.
- **Double-notify success ordering** — `feature.md` §2 "*Double-notify success
  pattern*" + gatt-profile.yaml lines 94-99 already pin `CONNECTED:<mode>`
  then `WIFI_READY:<ip>` on success, single `WIFI_FAILED` on failure. The
  app's `subscribeWifiProvisioning` consumes both in order.

## 3. Examples

Per `AGENTS.md`, the relevant existing code paths the new implementation
mirrors:

- **Prefix-based status token parsing**
  — `ui/src/services/ble.ts:249-283` (`subscribeStatusTokens` strict-equality
  filter; `subscribeLogStartRefused` `startsWith(prefix)` + `slice(prefix.length)`).
  The new `subscribeWifiProvisioning` reuses the same shape: `startsWith('NETWORKS:')`
  then `slice(prefix.length).split(',').filter(Boolean)`, and `indexOf(':')` once
  for `WIFI_READY:`.
- **`subscribeStatus` platform branching reuse**
  — `ui/src/services/ble.ts:161-183` already routes native `monitorCharacteristicForDevice`
  vs `subscribeStatusWeb` (`ble.ts:893-904`) transparently. All new subscriptions
  go through it, so Web Bluetooth gets the feed for free.
- **`sendCommand` writer reuse**
  — `ui/src/services/ble.ts:148-159` base64-encodes and writes the Command
  characteristic (web arm at `ble.ts:786-794` via `encoder.encode`). The three
  new writers (`scanWifi`, `connectWifi`, `startAccessPoint`) are thin wrappers
  over it, mirroring how `writeSleep` (`ble.ts:245-247`) wraps a single
  `BLE_COMMANDS.*` opcode.
- **`accessibilityLabel`-only convention** (zero `testID`s)
  — `ui/src/components/DevicesSheet.tsx:81,98,106` (scrim, add-device button,
  back button) and `src/components/LogsSection.tsx` (stream toggle). Every new
  `Menu` / `TextInput` / `Button` in `WifiSetup.tsx` follows the same
  convention and is consumed by both Maestro's `text:` matcher and Playwright's
  `getByLabel → aria-label`.
- **`react-native-paper` primitive set**
  — `PaperProvider` at `ui/src/app/_layout.tsx:3`; `Text`/`Button`/`Icon` at
  `ui/src/components/DevicesAdd.tsx:3`; `Switch` at
  `ui/src/components/LogsSection.tsx`; `Banner` at
  `ui/src/components/PermissionBanner.tsx:2`. `Menu`, `TextInput secureTextEntry`,
  and `ActivityIndicator` are all in-box `react-native-paper` (or, for the
  native `ActivityIndicator`, `react-native`) primitives — no design-system
  extension.
- **Notification center kind reuse** — `ui/src/utils/connect-device.ts:79-90`
  pushes `kind: 'connected'` and `kind: 'connection_failed'` through
  `useNotificationsStore.state.push` (`src/stores/notifications-store.ts:27`).
  The Wi-Fi provisioning success/failure callbacks reuse the same two kinds; no
  new `NotificationKind` is introduced.
- **Link-proven heuristic** — `ui/src/hooks/useDeviceBleSession.ts:79-119` flips
  `linkProven = true` on any well-known Status token. Extending
  `subscribeStatusTokens` to forward `CONNECTED:` lets the provisioning traffic
  count as proof-of-life without changing the heuristic's contract.
- **Web Bluetooth Playwright fake** — `ui/tests/e2e/web/tests/device-connectivity-bluetooth.spec.ts:20-29`
  already installs a stub `navigator.bluetooth` via `page.addInitScript` with
  the exact GATT service UUIDs from `BLE_UUIDS`. Extending the fake to answer
  `SCAN_WIFI` and `CONNECT:` writes with `NETWORKS:` and `WIFI_READY:` notifies
  reuses that harness.
- **i18n block reuse** — `ui/src/i18n/translations/en.ts:73-79` (`wifi.{connected,
  ipAddress, credentials, network, password}`) and `fr.ts:73-79` mirror each
  other and already carry the keys the new strings attach to. The
  `TranslationDictionary` type (`en.ts:213-219`) is extended in lockstep.

## 4. Implementation Plan

A plan (not yet code) for the `@ui` side of the feature. Each entry names the
file, the change, and the reason. Refer to `feature.md` §2 and
`contracts/ble/gatt-profile.yaml` for the normative opcode/token vocabulary.

### 4.1 `src/constants/ble.ts` — opcode/token vocabulary refresh

- **Replace `BLE_COMMANDS`** (currently lines 29-36) with the renamed + extended
  vocabulary from `feature.md` §2:
  - `SCAN_WIFI: 'SCAN_WIFI'` (new — one-shot Wi-Fi scan).
  - `CONNECT: (ssid, password) => 'CONNECT:${ssid}:${password}'` (renamed
    from `PROV`; separator changes `,` → `:`; NO escaping of `:` — passwords
    may contain `:`, the device splits on the first `:` only).
  - `START_AP: 'START_AP'` (renamed from `START_SOFTAP`).
  - `HOTSPOT: (ssid, password) => 'HOTSPOT:${ssid},${password}'` (unchanged
    per `feature.md` §7 follow-up #1; keeps `,` separator).
  - `TRANSFER_COMPLETE: 'TRANSFER_COMPLETE'` (unchanged).
  - `SLEEP: 'SLEEP'` (unchanged).
- **Extend `BLE_PAYLOAD_TOKENS`** (currently lines 38-56) with:
  - `NETWORKS: 'NETWORKS'` (new — prefix for the `NETWORKS:<csv>` one-shot
    scan result; empty tail = zero networks).
  - `WIFI_READY: 'WIFI_READY'` (renamed from `IP_READY`).
  - `WIFI_FAILED: 'WIFI_FAILED'` (renamed from `ERROR_WIFI`).
  - `CONNECTED: 'CONNECTED'` (already in the contract per gatt-profile.yaml
    line 65; add the token so the success double-notify can be forwarded).
- **Add `WIFI_CONNECT_TIMEOUT_MS = 15_000`** as a named export: the firmware's
  10 s Wi-Fi association window (per `feature.md` §1 wrong-password behaviour)
  plus the BLE round-trip margin. A client-side `setTimeout` on this value is
  treated as failure if no `WIFI_READY:` arrives — see §4.4.
- Retain `SOFTAP_SSID` / `SOFTAP_PASSWORD` (lines 26-27) unchanged; they back
  the credentials card the SoftAP path shows the user.

### 4.2 New `src/hooks/use-network-status.ts` — host-mode heuristic

- Activate the already-installed, currently-unused
  `@react-native-community/netinfo` dependency (declared in `package.json`
  line 8, imported nowhere). Follow the `Platform.OS === 'web'` *runtime
  branch* convention of `src/services/ble.ts` — NOT a `.web.ts` platform file
  (avoids duplicating the public surface and the jest mock harness).
- **Native arm** — `NetInfo.addEventListener` → reduce `state.type` to the
  union `'wifi' | 'ethernet' | 'cellular' | 'none'` (NetInfo already exposes
  `wifi`, `ethernet`, `cellular`, `unknown`, `none`; map `unknown` to `none`
  so we never silently pick Station mode on an uninitialized radio).
- **Web arm** — `navigator.connection?.type` when暴露; else fall back to
  `navigator.onLine` with `online`/`offline` listeners. Treat online-but-unknown
  as `'wifi'` (a desktop browser on an unknown link is the Station-mode case
  per `feature.md` §1: "host on Wi-Fi/ethernet").
- **Public surface** — `useNetworkStatus(): { kind: NetworkKind; prefersStationMode: boolean }`
  where `prefersStationMode = kind === 'wifi' || kind === 'ethernet'`. The hook
  returns a stable snapshot and updates on every NetInfo / `online` event.
- **Cleanup** — unsubscribe the NetInfo listener and detach the web listeners
  in the `useEffect` cleanup; mirror the `appStateSub.remove()` pattern at
  `useDeviceBleSession.ts:179`.

### 4.3 `src/services/ble.ts` — three writers + one subscription, all routed through `sendCommand` / `subscribeStatus`

Add these as named exports alongside `subscribeStatusTokens` (line 249) and
`writeSleep` (line 245). Native path: reuses `sendCommand` + `subscribeStatus`.
Web path: free via `sendCommandWeb` + `subscribeStatusWeb` — no new
web-specialised code.

- `scanWifi(deviceId): Promise<void>` — `sendCommand(deviceId, BLE_COMMANDS.SCAN_WIFI)`.
- `connectWifi(deviceId, ssid, password): Promise<void>` —
  `sendCommand(deviceId, BLE_COMMANDS.CONNECT(ssid, password))`. The template
  literal does NOT escape `:` — see §2.
- `startAccessPoint(deviceId): Promise<void>` —
  `sendCommand(deviceId, BLE_COMMANDS.START_AP)`.
- `subscribeWifiProvisioning(deviceId, { onNetworks, onReady, onFailed }): Subscription`:
  - `'NETWORKS:'` → `payload.slice('NETWORKS:'.length).split(',').filter(Boolean)`
    → `onNetworks(ssids)`. An empty tail (the literal `NETWORKS:`) yields `[]`
    and is passed through unchanged — the UI shows the empty state, not an error.
    The split is on `,` (the CSV separator), NOT on `:`; this is the
    `feature.md` §2 known-limitation case (an SSID with a comma splits into two
    bogus entries) and is tolerated per contract.
  - `'WIFI_READY:'` → `const i = payload.indexOf(':'); const ip = payload.slice(i + 1);`
    → `onReady(ip)`. `indexOf` (not `split`) is critical: an IPv6 lease with
    multiple `:` (e.g. a link-local `fe80::1`) survives intact, and the device's
    own `WIFI_READY:` prefix is stripped once. Mirrors `subscribeLogStartRefused`
    at `ble.ts:277-283`.
  - `'WIFI_FAILED'` (exact equality) → `onFailed()`.
  - **Unrecognised tokens are ignored** (`feature.md` §2's existing rule),
    including the success-path `CONNECTED:<mode>` — the subscription forwards
    `CONNECTED:` separately (next bullet) and does not need to act on it here.
  - The return value is the `Subscription` from `subscribeStatus`; the caller's
    `remove()` reveres the underlying monitor.
- **Extend `subscribeStatusTokens`** (lines 249-262) to also forward
  `BLE_PAYLOAD_TOKENS.CONNECTED` (prefix match, not exact equality, since the
  payload is `CONNECTED:STA` / `CONNECTED:AP`). This feeds
  `useDeviceBleSession`'s `linkProven = true` (`useDeviceBleSession.ts:170`)
  so provisioning traffic counts as proof-of-life. The `CONNECTED:` argument is
  discarded here — the heuristic only needs the token to set `linkProven`.
  `useDeviceBleSession` itself is unchanged.

### 4.4 New `src/components/WifiSetup.tsx` — the provisioning surface

- Mounted from `DevicesSheet.tsx` once the selected bluetooth device reaches
  `btState: 'connected'`. The mounting point mirrors how `DevicesList` /
  `DevicesAdd` are already children of `DevicesSheet` (lines 119-122) — no
  routing change, no new expo-router screen.
- **`react-native-paper` only** primitives:
  - `Menu` (Paper) for the SSID dropdown — anchor on a `Pressable` row showing
    the selected SSID (or the placeholder `translate('wifi.selectNetwork')`).
    Each `Menu.Item` carries the SSID verbatim as its title and the menu's
    anchor Pressable carries `accessibilityLabel={translate('wifi.selectNetwork')}`.
  - `TextInput` (Paper) with `secureTextEntry` for the password entry.
    `accessibilityLabel={translate('wifi.password')}`. NO `testID`.
  - `Button` (Paper) for the Connect action — disabled until both SSID and
    password are non-empty. `accessibilityLabel={translate('common.connect')}`.
  - `ActivityIndicator` (react-native — already used at `DevicesAdd.tsx:2`)
    shown during `scanning` and `connecting` phases.
- **Decision tree on mount** (driven by `useNetworkStatus`):
  - `prefersStationMode` → call `ble.scanWifi(device.id)`, show the
    `ActivityIndicator` + `translate('wifi.scanning')`. Populate the dropdown
    from `onNetworks(ssids)`. Empty list → render `translate('wifi.noNetworks')`
    and a Retry affordance that calls `ble.scanWifi` again. Once the user picks
    an SSID and enters a password, `ble.connectWifi(device.id, ssid, password)`.
  - otherwise (cellular / offline) → call `ble.startAccessPoint(device.id)`
    immediately, render `translate('wifi.startingHotspot')` and a credentials
    card showing `SOFTAP_SSID` (`'baby'`) and `SOFTAP_PASSWORD` (`'babypassword'`)
    from `constants/ble.ts` with `accessibilityLabel`s. The user joins the AP
    on their phone — no app-side password entry.
- **Result handling** (from `subscribeWifiProvisioning`):
  - `onReady(ip)`:
    1. `updateDevice(device.id, { ip, wifiState: 'connected', connected: true })`
       (via `useDevicesPanel` — the same store `connectDevice` already uses).
    2. `fetchHealth('http://' + ip)` (from `src/services/http.ts:28`) for the
       post-connect reachability check. `fetchHealth` already self-bounds at
       2 s with `AbortController`; no change there.
    3. On a healthy response → `push('connected',
       translate('devicesSheet.connectedMessage', { name: device.short }))`
       — reuses the existing `connected` notification kind. On an unhealthy
       response → fall through to the failure path.
  - `onFailed()` → `push('connection_failed', translate('wifi.failed'))`.
    Reuses the existing `connection_failed` kind. There is NO snackbar — the
    notification lands in `NotificationCenter` like every other device event.
- **Client-side timeout** — arm a `setTimeout(WIFI_CONNECT_TIMEOUT_MS)` at the
  moment `connectWifi` / `startAccessPoint` is invoked; if it fires before
  `onReady`/`onFailed`, treat as `onFailed` (a device that resets mid-connect
  never notifies). Cleared on any terminal transition. This is the
  `feature.md` §2 *Error-handling* "client-side timeout" rule made concrete.

### 4.5 `src/utils/device-helpers.ts` — drop the IP hardcode

- Remove `ip: '192.168.4.1'` from `createDeviceFromBle` (line 67). Leave `ip`
  `undefined` until `WIFI_READY:` supplies it via `updateDevice`.
- `normalizeDevice` (line 51) already passes `raw.ip` through, so a freshly
  created BLE device now has `ip: undefined` instead of a lying default.
- `DeviceCard.tsx:28` already renders `device.ip ?? '—'` for the wifi case and
  `device.name || '—'` for the bluetooth case. Adjust the bluetooth branch to
  render `device.ip` *when known* (i.e. once provisioning landed), falling back
  to `device.name`. A non-breaking change: a freshly-paired bluetooth tile shows
  the name; a provisioned tile shows the IP.

### 4.6 i18n — extend `wifi` block

Extend `src/i18n/translations/en.ts` lines 73-79 AND `fr.ts` lines 73-79 with
the keys `scanning`, `selectNetwork`, `noNetworks`, `connecting`, `failed`,
`startingHotspot`, `hotspotInstructions`. The existing keys
(`network`, `password`, `ipAddress`, `credentials`, `connected`) stay. Mirror
the additions in the `TranslationDictionary` type (`en.ts:213-219`) so TS stays
strict under `tsc --noEmit`.

### 4.7 Tests (referenced, not authored yet)

- **`src/services/__tests__/ble.test.ts`** — extend the existing `__mocks`
  harness (lines 7-52) for:
  - The three new writers (`scanWifi`, `connectWifi`, `startAccessPoint`)
    asserting `mockWrite` is called with the right base64 payload on the Command
    characteristic (`BLE_UUIDS.COMMAND_CHARACTERISTIC`).
  - `subscribeWifiProvisioning`:
    - A `NETWORKS:` payload decodes to the deduped SSID list (split on `,`,
      `filter(Boolean)`).
    - A truncated `NETWORKS:` tail still parses (no chunk reassembly).
    - An empty `NETWORKS:` tail yields `[]`.
    - A `WIFI_READY:192.168.4.1` payload forwards `onReady('192.168.4.1')`.
    - A `WIFI_READY:fe80::1` payload forwards `onReady('fe80::1')` intact
      (proves the single-`:` split).
    - `WIFI_FAILED` forwards `onFailed`.
    - An unknown token (`PONG`, `LOG_REFUSED_MTU:200`) is ignored by
      `subscribeWifiProvisioning` but still forwarded by
      `subscribeStatusTokens` where applicable.
  - Repeat a subset under the existing `Platform.OS = 'web'` describe block to
    exercise the Web Bluetooth arm via the same subscription helper.
- **New `src/hooks/__tests__/use-network-status.test.ts`** — mock
  `@react-native-community/netinfo` and assert:
  - `wifi`/`ethernet` → `prefersStationMode: true`.
  - `cellular`/`none`/`unknown` → `prefersStationMode: false`.
  - Cross-platform: under `Platform.OS = 'web'`, mock `navigator.connection`
    and `navigator.onLine`; assert online-but-unknown resolves to `wifi`
    (station), and `offline` resolves to `none` (AP).
- **Playwright E2E** in `ui/tests/e2e/web/tests/device-connectivity-bluetooth.spec.ts`
  — the fake `navigator.bluetooth` installer (lines 20-29) is extended so the
  Command characteristic's `writeValueWithResponse` handler answers:
  - A `SCAN_WIFI` write → enqueues a `NETWORKS:HomeNet,GuestNet` notification on
    the stubbed Status characteristic.
  - A `CONNECT:HomeNet:secret` write → enqueues `CONNECTED:STA` then
    `WIFI_READY:192.168.4.42`.
  - Assert the SSID dropdown populates from the notification (aria-label
    matchers via `getByLabel`), the password field fills, the Connect button
    fires, and the IP renders after `WIFI_READY:`.

## 5. Commit Plan

Ordered list of atomic commits; `main` interleaves this with the ESP32 §5 by
dependency. Each commit keeps `yarn run check` (format, lint, typecheck, jscpd,
knip) green and jest passing. Subjects follow Conventional Commits + commitlint
(50-char subject soft limit, 72-char body wrap). The `i18n` commit precedes the
`WifiSetup` commit so that the new translation keys exist before `WifiSetup`
references them under `tsc --noEmit` — this is the only deviation from the
"foundation-first" sketch in the task brief, made to honour the hard
atomic/green-commit constraint.

1. **`chore(ui): refresh BLE command vocabulary`**
   - Files: `src/constants/ble.ts`
   - Replace `BLE_COMMANDS` with the renamed/extended vocabulary from
     `feature.md` §2 (`SCAN_WIFI`, `CONNECT(ssid, password)` with no `:`
     escaping, `START_AP`; keep `HOTSPOT`, `TRANSFER_COMPLETE`, `SLEEP`); extend
     `BLE_PAYLOAD_TOKENS` with `NETWORKS`, `WIFI_READY`, `WIFI_FAILED`,
     `CONNECTED`; add `WIFI_CONNECT_TIMEOUT_MS = 15_000`. No consumer touched
     yet, so the build stays green.

2. **`feat(ui): add wifi provisioning ble service helpers`**
   - Files: `src/services/ble.ts`
   - Add `scanWifi`, `connectWifi`, `startAccessPoint` as thin wrappers over
     `sendCommand` (web arm free via `sendCommandWeb`); add
     `subscribeWifiProvisioning` decoding `NETWORKS:` (split on `,`,
     `filter(Boolean)` — empty tail yields `[]`), `WIFI_READY:` (single
     `indexOf(':')` slice so IPv6 leases survive), and `WIFI_FAILED` exact;
     extend `subscribeStatusTokens` to prefix-forward `CONNECTED` so
     provisioning traffic counts toward `linkProven` in `useDeviceBleSession`
     (unchanged). No UI consumer yet — green.

3. **`feat(ui): add useNetworkStatus host-mode hook`**
   - Files: `src/hooks/use-network-status.ts`
   - Activate the already-declared, currently-unused
     `@react-native-community/netinfo` dependency with the
     `Platform.OS === 'web'` *runtime* branch (no `.web.ts` duplicate): native
     arm reduces NetInfo `state.type` to `wifi|ethernet|cellular|none` (`unknown`
     → `none`); web arm uses `navigator.connection?.type` then
     `navigator.onLine` (online-but-unknown → `wifi`). Public surface
     `useNetworkStatus(): { kind; prefersStationMode }` with listener cleanup
     mirroring `useDeviceBleSession.ts:179`. Standalone hook — green.

4. **`feat(ui): extend wifi i18n keys`**
   - Files: `src/i18n/translations/en.ts`, `src/i18n/translations/fr.ts`
   - Extend the `wifi` block (lines 73–79 in both) with `scanning`,
     `selectNetwork`, `noNetworks`, `connecting`, `failed`, `startingHotspot`,
     `hotspotInstructions`; keep existing `network`, `password`, `ipAddress`,
     `credentials`, `connected`; mirror the additions in the
     `TranslationDictionary` type (`en.ts:213-219`) so `tsc --noEmit` stays
     strict. Pure data — green.

5. **`feat(ui): add WifiSetup provisioning surface`**
   - Files: `src/components/WifiSetup.tsx`, `src/components/DevicesSheet.tsx`
   - New `WifiSetup` component using only in-box React-Native-Paper primitives
     (`Menu`, `TextInput secureTextEntry`, `Button`) plus `ActivityIndicator`
     from `react-native`, every interactive element carrying
     `accessibilityLabel` (zero `testID`); mounted from `DevicesSheet.tsx` once
     the selected device reaches `btState: 'connected'` (mirrors the existing
     `DevicesList`/`DevicesAdd` children mount, no new expo-router screen).
     Decision tree on mount driven by `useNetworkStatus`:
     `prefersStationMode` → `ble.scanWifi` + dropdown populated from
     `onNetworks`, then `ble.connectWifi(ssid, password)`; otherwise →
     `ble.startAccessPoint` + `SOFTAP_SSID`/`SOFTAP_PASSWORD` credentials card.
     `subscribeWifiProvisioning` results: `onReady(ip)` → `updateDevice({ ip,
     wifiState: 'connected', connected: true })` then `fetchHealth('http://'+ip)`
     and `push('connected', …)` on healthy; `onFailed` →
     `push('connection_failed', translate('wifi.failed'))`. A 15 s
     `WIFI_CONNECT_TIMEOUT_MS` `setTimeout` armed at the connect call treats a
     silent device as failure. No snackbar — `NotificationCenter` is the only
     surface. Depends on commits 1–4 — green.

6. **`refactor(ui): drop hardcoded device IP fallback`**
   - Files: `src/utils/device-helpers.ts`, `src/components/DeviceCard.tsx`
   - Remove `ip: '192.168.4.1'` from `createDeviceFromBle` (line 67); leave `ip`
     `undefined` until `WIFI_READY:` supplies it via `updateDevice`.
     `normalizeDevice` (line 51) already passes `raw.ip` through, so a freshly
     paired BLE device now has `ip: undefined` (a non-breaking change since the
     `Connected:` flow in commit 5 supplies the real IP). Adjust the bluetooth
     branch of `DeviceCard.tsx:28` to render `device.ip` *when known*, falling
     back to `device.name`; the wifi branch already does `device.ip ?? '—'`.
     Non-breaking: an unprovisioned tile shows the name, a provisioned tile
     shows the IP.

7. **`test(ui): cover wifi provisioning UI path`**
   - Files: `src/services/__tests__/ble.test.ts`,
     `src/hooks/__tests__/use-network-status.test.ts`,
     `ui/tests/e2e/web/tests/device-connectivity-bluetooth.spec.ts`
   - Extend `ble.test.ts` mock harness for the three writers (assert base64
     payload on `BLE_UUIDS.COMMAND_CHARACTERISTIC`) and for
     `subscribeWifiProvisioning`: `NETWORKS:` SSID split with `filter(Boolean)`,
     truncated `NETWORKS:` tail parses without reassembly, empty tail → `[]`,
     `WIFI_READY:192.168.4.1` → `onReady('192.168.4.1')`,
     `WIFI_READY:fe80::1` → `onReady('fe80::1')` (proves single-`:` split),
     `WIFI_FAILED` → `onFailed`; repeat a subset under `Platform.OS = 'web'`.
     Add `use-network-status.test.ts` mocking NetInfo (`wifi`/`ethernet` →
     `prefersStationMode: true`; `cellular`/`none`/`unknown` → `false`) and the
     web arm via `navigator.connection` / `navigator.onLine`. Extend the
     Playwright bluetooth fake so `SCAN_WIFI` write → `NETWORKS:HomeNet,GuestNet`
     notify, `CONNECT:HomeNet:secret` write → `CONNECTED:STA` then
     `WIFI_READY:192.168.4.42`; assert dropdown populates via aria-label,
     password fills, Connect fires, IP renders after `WIFI_READY:`.