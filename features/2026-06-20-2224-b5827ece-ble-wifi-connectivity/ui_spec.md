---
spec: ui
status: agreed
objection_count: 0
---

# UI Review

## 1. Verdict

**Feasible.** The BLE/Wi-Fi hybrid connectivity feature is implementable within the existing
Expo / React Native (TypeScript) application. The data schema in `feature.md` aligns with both
`/contracts/ble/gatt-profile.yaml` (BLE commands and notifications are strings on the existing
Command/Status characteristics) and `/contracts/http/openapi.yaml` (the `/upload`, `/status`,
and `/health` endpoints are already defined).

The connection UI state machine (`idle → detecting → wifi → done → connected`) matches the
reference design in `ui/examples/claude-design/IMPLEMENTATION_PROMPT.md`, and the Material 3
token set in `theme.jsx` can be ported verbatim as a `react-native-paper` theme override.

**Key risks:**

1. **Custom dev build required.** `react-native-ble-plx` cannot run in Expo Go — the project
   must migrate to EAS custom dev client (`expo-dev-client`). This is a one-time infra change
   but blocks all BLE testing on physical devices.
2. **Platform-specific network binding.** Forcing HTTP traffic through the ESP32's Wi-Fi
   interface (which has no internet) requires Android `WifiNetworkSpecifier` +
   `bindProcessToNetwork` and iOS `NEHotspotConfiguration`. These are native modules not
   abstracted by `react-native-wifi-reborn` on iOS; a thin native shim or config plugin may
   be needed for the iOS path.
3. **500 ms latency budget.** BLE scanning and Wi-Fi mode switching are inherently multi-second
   operations. The staged ConnectSteps UI (with spinners per phase) keeps perceived latency
   acceptable, but the `done → connected` health-check round-trip must stay under 500 ms on a
   local Wi-Fi link. Retry logic (3 attempts) should use exponential back-off starting at
   200 ms.
4. **Permission denial recovery.** Android requires `ACCESS_FINE_LOCATION` + `BLUETOOTH_SCAN` /
   `BLUETOOTH_CONNECT` for BLE scanning. iOS requires `BLUETOOTH_PERIPHERAL` usage description.
   Denial must surface a recoverable Banner with a "Grant" action that deep-links to OS
   settings — not a dead-end.

## 2. Active Objections

No objections. The proposed contract is consistent with `/contracts/ble/gatt-profile.yaml`,
`/contracts/http/openapi.yaml`, and the UI reference design.

## 3. Resolved Objections

_(none)_

## 4. Implementation Plan

### Files / modules

All paths relative to `ui/src/`.

```
types/
  device.ts                     # Device, Transport, ConnectionPhase, LinkState interfaces
  ble-payloads.ts               # Zod schemas for BLE command/notification string parsing

constants/
  theme.ts                      # M3 light/dark token sets (ported from theme.jsx)
  ble.ts                        # UUIDs, device name prefix, command/notification prefixes

services/
  ble.ts                        # BLE scan, connect, write command, subscribe notifications
  http.ts                       # HTTP client (fetchStatus, fetchHealth, uploadFile)
  mdns.ts                       # mDNS discovery wrapper (react-native-zeroconf)
  network-bindng.ts             # Platform-specific: bind process to ESP32 Wi-Fi network
  network-bindng.android.ts     # Android: WifiNetworkSpecifier + bindProcessToNetwork
  network-bindng.ios.ts         # iOS: NEHotspotConfiguration join
  connection-manager.ts         # Unified state machine orchestrating BLE → Wi-Fi handoff

hooks/
  use-ble-scan.ts               # Exposes scan results, start/stop, error state
  use-connection.ts             # Connection state machine (idle/detecting/wifi/done/connected)
  use-devices.ts                # Device list CRUD, persisted via AsyncStorage
  use-permissions.ts            # BLE + location permission request/check/denied state
  use-network-status.ts         # Wrapper over @react-native-community/netinfo
  use-theme-preference.ts       # Light/dark toggle, persisted, OS default

components/
  ConnectSteps.tsx              # Staged connection progress (3 steps BT / 2 steps Wi-Fi)
  DeviceCard.tsx                # Selected device card for Settings header
  DeviceRow.tsx                 # Row in DevicesSheet list
  TransportTag.tsx              # "Bluetooth" / "Wi-Fi" chip
  StatusDot.tsx                 # Pulsing connection indicator
  PermissionBanner.tsx          # Recoverable banner when permissions denied
  BleSection.tsx                # Bluetooth detail card (rows hidden when off)
  WifiSection.tsx               # Wi-Fi detail card (rows hidden when off)
  ManualEntry.tsx               # Manual HTTP target field + test connection
  ThemeToggle.tsx               # Light/dark switch

screens/
  SettingsScreen.tsx            # Main screen (replaces DeviceInfoScreen as index)

app/
  _layout.tsx                   # Add PaperProvider theme prop + SafeAreaProvider
  index.tsx                     # Point to SettingsScreen (DeviceInfoScreen → /device-info)
  device-info.tsx               # Existing DeviceInfoScreen preserved at sub-route
  settings.tsx                  # Re-export SettingsScreen (named route)
```

### Data layer

**BLE service** (`services/ble.ts`):
- `initialize()` — create BleManager instance, check BLE state.
- `startScan(filter: string)` — scan for devices matching name prefix `baby` (from
  `gatt-profile.yaml` `device_name: baby`). Returns `Observable<ScanResult>`.
- `connect(deviceId: string)` — connect + discover services. Resolve the Baby Control
  service UUID `a1b2c3d4-1234-5678-9abc-def012345678`.
- `sendCommand(deviceId: string, cmd: string)` — write to Command characteristic
  `…679` (write).
- `subscribeStatus(deviceId: string, cb: (payload: string) => void)` — monitor
  Status characteristic `…67a` (notify). Parse prefix (`CONNECTED:`, `ERROR_WIFI`,
  `IP_READY:`, `TRANSFER_PROGRESS:`).
- `disconnect(deviceId: string)`.

**BLE payload parsing** (`types/ble-payloads.ts`):
- Zod schemas for each notification type:
  - `ConnectedNotification = z.object({ type: z.literal('CONNECTED'), mode: z.enum(['STA','AP','HOTSPOT']) })`
  - `IpReadyNotification = z.object({ type: z.literal('IP_READY'), ip: z.string().ip() })`
  - `ErrorWifiNotification = z.object({ type: z.literal('ERROR_WIFI') })`
  - `TransferProgressNotification = z.object({ type: z.literal('TRANSFER_PROGRESS'), percent: z.number().min(0).max(100) })`
- `parseNotification(raw: string)` — match prefix, parse with Zod, return union type.

**HTTP client** (`services/http.ts`):
- `fetchStatus(baseUrl: string): Promise<DeviceStatus>` — `GET /status`, validate with Zod
  against the `DeviceStatus` schema from `openapi.yaml` (mode, ip, ssid?, rssi?, storage_free).
- `fetchHealth(baseUrl: string): Promise<boolean>` — `GET /health`, returns `true` if
  `{ status: 'ok' }`, `false` otherwise. Timeout: 2 s.
- `uploadFile(baseUrl: string, file: { uri: string; name: string; type: string }):
  Promise<UploadResult>` — `POST /upload` as `multipart/form-data`. Validate response with
  Zod (`filename`, `size`, `success`). Retry up to 3× on network failure with exponential
  back-off (200 ms / 400 ms / 800 ms). Handle 507 (storage full) as a terminal error.

**mDNS discovery** (`services/mdns.ts`):
- `startDiscovery(): Observable<MdnsDevice>` — wrap `react-native-zeroconf`, filter by
  service type `_baby._tcp.` (or the registered mDNS service name).
- `stopDiscovery()`.

**Network binding** (`services/network-binding.ts`):
- Platform-split via Metro suffix resolution:
  - **Android** (`.android.ts`): `bindToSoftAP(ssid: string)` — build `WifiNetworkSpecifier`
    with SSID, request network via `ConnectivityManager.requestNetwork()`, then
    `bindProcessToNetwork()`. `unbind()` to restore default routing.
  - **iOS** (`.ios.ts`): `joinSoftAP(ssid: string, password?: string)` — use
    `NEHotspotConfiguration` to join the ESP32 SSID. Handle the "no internet" captive
    portal dialog (iOS shows it automatically; user must tap "Join Without Internet").
  - **Default** (`.ts`): no-op stub for web/test.

**Connection manager** (`services/connection-manager.ts`):
- Orchestrates the full `idle → detecting → wifi → done → connected` flow.
- Accepts a `Device` and a `mode` ('STA' | 'AP' | 'HOTSPOT').
- Emits phase transitions via callback or event emitter.
- On `detecting`: starts BLE scan, auto-connects to first match.
- On `wifi`: sends mode command via BLE (`PROV:`, `START_SOFTAP`, `HOTSPOT:`), waits for
  `IP_READY` notification, binds network, verifies with `fetchHealth()`.
- On `done`: marks device connected, clears link state.
- On error: emits error, resets to `idle`, surfaces recoverable message.

### UI surface

**Theme** (`constants/theme.ts`):
- Port `TOKENS.light` and `TOKENS.dark` from `theme.jsx` verbatim.
- Create two `react-native-paper` `MD3LightTheme` / `MD3DarkTheme` overrides mapping
  `colors.primary`, `colors.surface`, `colors.onSurface`, etc. to the token values.
- Green connectivity accent: light primary `#1f8a5b`, dark primary `#5fdc9b`.
- Fonts: `Roboto` (UI) and `Roboto Mono` (technical values: MAC, SSID, IP, RSSI) via
  `expo-font` (re-install if needed, or use `react-native-paper` defaults).

**Settings screen** (`screens/SettingsScreen.tsx`):
- ScrollView layout with stacked `Card` components (react-native-paper):
  1. **Selected device card** — `DeviceCard` showing name, transport tag, Connect/Disconnect
     button. While connecting, inline `ConnectSteps` replaces the button.
  2. **Bluetooth detail card** — `BleSection`: header with status pill (`Scanning` /
     `Paired` / off). Rows (name, MAC, RSSI, role) visible only when `btOn`.
  3. **Wi-Fi detail card** — `WifiSection`: header with status pill (`Connecting` /
     `Connected` / `Off`). Rows (SSID, IP, RSSI, link speed, security) visible only
     when `wifiOn`.
  4. **Appearance** — `ThemeToggle` (light/dark/system).
  5. **About** — link to `/device-info` (existing DeviceInfoScreen).
- FAB or header button opens `DevicesSheet`.
- `PermissionBanner` shown at top when BLE/location permissions denied, with "Grant" action
  linking to OS settings.

**DevicesSheet** (`components/DevicesSheet.tsx`):
- Modal bottom sheet (`react-native-paper` `Modal` + `BottomSheet` pattern).
- **YOUR DEVICES** section: list of `DeviceRow` items. Each row: `StatusDot` + name +
  `TransportTag` + connected/disconnected label. Tap → select + close sheet.
- **ADD A DEVICE** section:
  - Segmented control: `Bluetooth` | `Wi-Fi` (react-native-paper `SegmentedButtons`).
  - **Bluetooth tab:** live BLE scan results streaming in with RSSI. "Add" button per row.
  - **Wi-Fi tab:** mDNS scan results + `ManualEntry` component (HTTP target `M3Field` +
    "Test connection" button + "Add").
  - Newly added device auto-selected.

**ConnectSteps** (`components/ConnectSteps.tsx`):
- Vertical stepper with connector lines.
- Bluetooth device: 3 steps — "Detecting equipment" (BLE scan), "Linking over Wi-Fi"
  (Wi-Fi handoff), "Connected" (ready).
- Wi-Fi device: 2 steps — "Connecting over Wi-Fi", "Connected".
- Active step: `ActivityIndicator` spinner. Completed step: check icon. Pending step:
  greyed out.
- Animation: step transitions with 150 ms fade (no `react-native-reanimated` needed;
  `LayoutAnimation` suffices).

**Design system compliance:**
- All surfaces use `react-native-paper` `Card` (borderRadius 20, elevated/elevated mode).
- Buttons: `Button` with `mode="contained"` (Connect), `mode="contained-tonal"` (Add),
  `mode="outlined"` (Disconnect), `mode="text"` (See all).
- Text fields: `TextInput` with `mode="outlined"` (ManualEntry).
- Status indicators: custom `StatusDot` (pulsing via `Animated` API).
- Snackbar: `react-native-paper` `Snackbar` for "Connected · {short}" toast.
- Colors, elevation, and typography all derived from the `theme.ts` token set.

### State & UX

**Connection state machine:**
```
type ConnectionPhase = 'idle' | 'detecting' | 'wifi' | 'done' | 'error';

interface LinkState {
  deviceId: string | null;
  phase: ConnectionPhase;
  error?: string;
}
```

- `idle` → user taps Connect → `detecting` (BLE scan starts).
- `detecting` → first matching device found → `wifi` (send mode command, wait for IP_READY).
- `wifi` → IP received + network bound + health check passes → `done`.
- `done` → mark `device.connected = true`, clear link, show Snackbar.
- Any phase → timeout or error → `error` → show `PermissionBanner` or error Snackbar with
  "Retry" action → back to `idle`.

**Timeouts:**
- BLE scan: 15 s (matching prototype's detecting phase UX, but real async).
- Wi-Fi connection (BLE `PROV:` → `IP_READY`): 10 s (per feature.md).
- Health check (`GET /health`): 2 s per attempt, 3 attempts.
- Total worst-case `detecting → connected`: ~27 s. Staged UI keeps user informed.

**Permission lifecycle:**
- On first BLE scan attempt, check permissions via `use-permissions.ts`.
- If not granted: show `PermissionBanner` at top of SettingsScreen with message and
  "Grant" button → `PermissionAndroid.requestMultiple()` / iOS `Alert` → OS settings.
- If permanently denied: Banner persists with "Open Settings" deep link.
- BLE section and Connect button disabled while permissions missing.

**Disconnect:**
- Cancel in-flight BLE scan / connection.
- Unbind network (Android: `unbindProcessToNetwork()`; iOS: remove hotspot config).
- Send `TRANSFER_COMPLETE` via BLE if transfer was active.
- Reset `link` to `idle`, set `device.connected = false`.

**Error states:**
- `ERROR_WIFI` from BLE: show Snackbar "Wi-Fi connection failed. Check credentials and retry."
- HTTP 507 from `/upload`: show Snackbar "Device storage full."
- Network unreachable after binding: show Banner "Cannot reach device. Move closer and retry."
- All errors are recoverable — no dead-end screens.

**Latency budget (≤ 500 ms):**
- `done → connected` health check: `GET /health` on local Wi-Fi should complete in
  < 100 ms. With 3 retries at 200/400/800 ms back-off, worst case is ~1.4 s — but the
  first attempt should succeed on a stable local link.
- UI transitions (step animations, card expand/collapse): ≤ 150 ms.
- Device list render: FlatList with `initialNumToRender={10}` — no jank.

### Tests

**Unit tests (Jest + mocks):**

| Spec file | What it covers | Mocks |
| --- | --- | --- |
| `__tests__/services/ble.test.ts` | Scan filtering, command write, notification parsing | `react-native-ble-plx` mock (BleManager) |
| `__tests__/services/http.test.ts` | fetchStatus/fetchHealth/uploadFile, retry on 507, Zod validation | `fetch` global mock |
| `__tests__/services/connection-manager.test.ts` | Phase transitions, timeout handling, error recovery | BLE + HTTP + network-binding mocks |
| `__tests__/hooks/use-connection.test.ts` | State machine hook, phase emission, cleanup | `connection-manager` mock |
| `__tests__/hooks/use-permissions.test.ts` | Grant/deny/permanently-denied states | `react-native-permissions` mock |
| `__tests__/hooks/use-devices.test.ts` | CRUD, persistence, auto-select on add | `AsyncStorage` mock |
| `__tests__/components/ConnectSteps.test.tsx` | 3-step BT flow, 2-step Wi-Fi flow, spinner/check rendering | — (shallow render) |
| `__tests__/components/DeviceCard.test.tsx` | Renders name, transport tag, connect/disconnect button | — |
| `__tests__/screens/SettingsScreen.test.tsx` | Full screen: selected device, BT/Wi-Fi sections hidden when off, permission banner | All services mocked |

**Mock strategy:**
- `react-native-ble-plx`: mock `BleManager` with `jest.fn()` for `startDeviceScan`,
  `connectToDevice`, `writeCharacteristicWithResponseForDevice`,
  `monitorCharacteristicForDevice`.
- `fetch`: global mock returning configurable responses for `/status`, `/health`, `/upload`.
- `react-native-zeroconf`: mock `Zeroconf` with event emitter for `found` / `resolved`.
- `@react-native-community/netinfo`: mock `addEventListener` and `fetch`.
- `react-native-wifi-reborn`: mock `connectToProtectedSSID`, `getCurrentWifiSSID`.
- Network binding: mock platform-specific modules with `jest.mock` per suffix.

## 5. Commit Plan

1. `feat(types): add device and connection types` — Device, Transport, ConnectionPhase, LinkState interfaces + Zod schemas for BLE payloads.
2. `feat(constants): add M3 theme tokens and BLE UUIDs` — Port theme.jsx token sets to theme.ts; BLE service/characteristic UUID constants.
3. `feat(theme): configure Paper light/dark theme` — Wire MD3LightTheme/MD3DarkTheme overrides into PaperProvider in _layout.tsx.
4. `feat(services): add BLE scan and command service` — ble.ts with scan, connect, write command, subscribe notifications.
5. `feat(services): add HTTP client for device endpoints` — http.ts with fetchStatus, fetchHealth, uploadFile + Zod validation + retry.
6. `feat(services): add mDNS discovery wrapper` — mdns.ts wrapping react-native-zeroconf with service type filter.
7. `feat(services): add network binding for Wi-Fi handoff` — Platform-split network-binding.ts (.android.ts / .ios.ts) for forcing traffic to ESP32.
8. `feat(services): add connection manager state machine` — Orchestrates idle→detecting→wifi→done→connected flow.
9. `feat(hooks): add BLE, connection, device, permission hooks` — use-ble-scan, use-connection, use-devices, use-permissions, use-theme-preference.
10. `feat(components): add ConnectSteps staged progress` — 3-step BT / 2-step Wi-Fi stepper with spinner and check icons.
11. `feat(components): add device list and sheet components` — DeviceCard, DeviceRow, TransportTag, StatusDot, DevicesSheet, ManualEntry.
12. `feat(components): add BT and Wi-Fi detail sections` — BleSection and WifiSection with conditional row visibility.
13. `feat(components): add permission banner` — Recoverable Banner with "Grant" action linking to OS settings.
14. `feat(screens): add Settings screen` — Main screen composing all cards, sections, FAB, and theme toggle.
15. `refactor(app): restructure routes for settings` — index.tsx → SettingsScreen; move DeviceInfoScreen to /device-info sub-route.
16. `chore(deps): install BLE, Wi-Fi, mDNS, netinfo deps` — react-native-ble-plx, @react-native-community/netinfo, react-native-wifi-reborn, react-native-zeroconf + EAS dev client.
17. `test(services): cover BLE, HTTP, and connection manager` — Jest specs with mocked BleManager, fetch, and zeroconf.
18. `test(hooks): cover connection and permission hooks` — Jest specs for state transitions and permission lifecycle.
19. `test(components): cover ConnectSteps and device components` — Render tests for step flow, transport tags, section visibility.
20. `test(screens): cover Settings screen integration` — Full screen test with all services mocked, verifying layout and interactions.

## 6. Examples

| Example | Description | Path |
| --- | --- | --- |
| Connection UI reference | HTML prototype with state machine, staged steps, Material 3 tokens | `ui/examples/claude-design/IMPLEMENTATION_PROMPT.md` |
| Material 3 theme tokens | Light/dark token sets (TOKENS.light / TOKENS.dark) + primitives | `ui/examples/claude-design/theme.jsx` |
| BLE GATT profile | Service/characteristic UUIDs and properties for Baby Control | `contracts/ble/gatt-profile.yaml` |
| HTTP API contract | OpenAPI spec for /upload, /status, /health, /revisions | `contracts/http/openapi.yaml` |
| Existing revisions pattern | Example of service + hook + component + screen wiring | `ui/src/api/revisions.ts`, `ui/src/components/RevisionsCard.tsx` |
| UI spec template | Blackboard template for UI review specs | `features/templates/ui_spec.md` |
