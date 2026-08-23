---
id: 2026-08-23-1405-23536a1b-photo-quality
title: Photo quality — correct colour and exposure on every capture
spec: ui
status: agreed
objection_count: 0
created: 2026-08-23
---

# UI Review — Photo quality

## 1. Verdict

**Feasible. No objections.** Four controls in one new section of the existing
Settings screen. No new dependency, no new route, no new navigation state.

Two constraints shape the design and are not negotiable:

- **There is no Slider.** `react-native-paper` ships none and
  `@react-native-community/slider` is not in `package.json`. `ui/AGENTS.md`
  forbids adding a dependency without an explicit decision. `exposure_bias` is
  five discrete steps, so `SegmentedButtons` is both available and correct.
- **Both transports or the panel is dead half the time.** The
  exclusive-energy-modes invariant keeps exactly one radio up, and the app has
  no transport-agnostic command layer — the choice is made per call site by
  connection mode. `feature.md` §2 already requires BLE and HTTP parity, which
  is what makes this workable.

## 2. Active Objections

None.

## 3. Resolved Objections

None raised. Recording one avoided premise, because the brief that produced
this feature assumed it: **`PUT /prefs`, `SET_PREF:`, `GET_PREF` and `PREF:` do
not exist.** They were deleted by commit `b0e3a20`
(`contracts/ble/gatt-profile.yaml:44-47,180-181`), and
`ui/tests/e2e/android/flows/settings-wifi-provisioning.yaml:9-10,34,50`
actively asserts their absence. Camera settings are net-new vocabulary on both
wires; the retired names must not be reused.

## 4. Implementation Plan

### 4.1 Where it goes

Settings **is** the index route — `ui/src/app/index.tsx:1-5` renders
`ui/src/screens/SettingsScreen.tsx`. There is no `/settings` path and none is
added.

New `<SectionLabel>` + `<CameraSection>` pair in `SettingsScreen.tsx`, sited
between Logs (`:118-123`) and Language (`:128-129`). The file's own comment at
`:125-127` states the ordering rule: device-specific sections above, app
preferences below. Camera settings are device-specific, so they sit above the
divide.

Gated on a selected, **reachable** device: `showConnection` in
`SettingsScreen.tsx`, i.e. `isDeviceReachable` — the same predicate the
**Connection details** section uses, NOT the one Logs uses.

⚠️ An earlier draft of this line said "same predicate the Logs section uses",
which is wrong and was implemented literally. Logs is gated on `device.paired`,
and that is correct *for Logs* because log streaming is a BLE characteristic.
`paired` is BLE-pairing state, and `connectionModeWifiUpdate`
(`ui/src/utils/wifi-provisioning.ts:82-89`) sets it **false** on every Wi-Fi
bring-up under the exclusivity invariant — so gating the camera panel on it hid
the panel exactly when HTTP became reachable, which is the one thing §1 says
must not happen. Reuse `connectionModeOf` / `isWifiMode` / `isDeviceReachable`
from `ui/src/utils/device-helpers.ts:23,55,68`; do not re-derive reachability.

The settings have full parity over both transports, so ANY live link qualifies —
`isDeviceReachable` is `btState === 'connected' || (ip != null && wifiState ===
'connected')`, which also guarantees the `ip` the HTTP branch needs.

### 4.2 Controls

| Setting | Control | Why |
|---|---|---|
| `light_frequency` | `SegmentedButtons` — 50 Hz / 60 Hz / Auto | house style for enums (`LanguageSection.tsx:32-48`, `ConnectionModePicker.tsx:207`) |
| `exposure_bias` | `SegmentedButtons` — −2 −1 0 +1 +2 | five discrete steps; no Slider exists (§1) |
| `low_light` | `SegmentedButtons` — On / Off / Auto | three-valued, so `Switch` cannot express it |
| `orientation` | `SegmentedButtons` — Normal / Flip / Mirror / 180° | four-valued |

All four inside one `M3Card` (`ui/src/components/M3Card.tsx`), matching the
other sections' `<M3Card style={styles.sectionCard} contentStyle={styles.content}>`.
Read-only sensor / resolution shown with `InfoRow`
(`ui/src/components/InfoRow.tsx`).

⚠️ **jscpd** (`.jscpd.json`: `minTokens: 50`, `threshold: 1`, run by
`.githooks/pre-commit` via `yarn run check`) will fail on four near-identical
segmented rows. Build **one** `CameraSettingRow` taking
`{ label, value, options, onChange, disabled }` and render it four times. This
is a hard gate, not a style preference.

`Menu` is not an option — `WifiManualForm.tsx:411` records the deliberate
rejection of Paper's `Menu` for inline pickers.

### 4.3 Data flow

- `ui/src/services/http.ts` — `fetchCameraSettings` / `putCameraSettings`.
  Follow the module's established shape exactly: zod schema declared at module
  top (like `DeviceStatusSchema:31`), `withHttpRetries(async (timeoutMs) => …)`,
  and **contractual non-2xx RETURNED as an `Outcome` union, not thrown** —
  `withHttpRetries` only retries thrown errors (`:126-133`), so a 400 must not
  be blind-retried. Out-of-contract statuses throw.
- `ui/src/constants/ble.ts:24-52` — add `GET_CAM` and the `SET_CAM:` builder to
  `BLE_COMMANDS`; add the `CAM:` token to `BLE_PAYLOAD_TOKENS` (`:54-117`).
- `ui/src/services/ble.ts` — one thin `export async function` per opcode over
  `sendCommand` (`:161`), matching `capturePhoto:366` / `queryStatus:318`. Add
  the `CAM:` branch to `subscribeStatusTokens` (`:265-315`) — the allowlist
  exists **once** and is shared by the Web Bluetooth arm via
  `subscribeStatus → subscribeStatusWeb`, per its own comment at `:293-295`.
- Parser as a pure util in `ui/src/utils/camera-settings.ts`, mirroring
  `ui/src/utils/photos.ts` (`parsePhotoToken`) — consumed from
  `ui/src/hooks/useDeviceBleSession.ts`.
- Transport choice at the call site, mirroring the capture split spelled out at
  `ui/src/screens/PhotosScreen.tsx:77-86`: Wi-Fi mode ⇒ HTTP, Bluetooth mode ⇒
  BLE. Never "whichever link happens to be up".

### 4.4 State

`ui/src/stores/camera-store.ts` (new) — zustand + `persist` over
`zustandStorage` (`ui/src/utils/mmkv.ts:8-19`), keyed by device id
(`Record<deviceId, CameraSettings>`), exactly the shape of
`ui/src/stores/photos-store.ts:11-41`, with a module-level selector exported
beside it (`selectCameraSettings`).

Deliberately **not** on the `Device` type (`ui/src/types/device.ts`) — that is
live link state held by `useDevices`, not persisted preferences.

The store is a cache for instant paint, not the source of truth: the device's
`GET` response wins on every read, since the firmware may clamp a value
(`exposure_bias` on the ±5 sensor family) or fall back to defaults after an NVS
loss.

### 4.5 Copy

`ui/src/i18n/translations/en.ts` (`settings:` block, `:48-97`) **and**
`fr.ts` — French is required and type-checked, and
`i18n-locale-switching.spec.ts` exercises it. The hand-maintained
`TranslationDictionary` type in `en.ts` (`:300+`) must be updated alongside the
literal. No raw strings anywhere; everything through `useLocale()`'s
`translate('settings.camera.…')`.

Copy follows `feature.md`: describe the result, not the camera. "Indoor light
frequency", not "banding filter". "Brighter / darker", not "AE level". Match
the comment density of the surrounding keys — existing entries document *why*
each string reads as it does.

### 4.6 Conventions

- Files kebab-case (`camera-settings.ts`, `camera-store.ts`); components in
  `src/components/` are de-facto PascalCase (`CameraSection.tsx`) — match the
  neighbours.
- Path alias `@/*` → `src/*` is mandatory; no deep relative imports.
- `strict` TypeScript; type every exported function and component; no `any`.
- Prettier: single quotes, semicolons, trailing commas, 100 columns.
- **No `testID`, ever** — `WifiManualForm.tsx:55` states the rule and `grep`
  confirms zero in `src/`. Every interactive element carries an
  `accessibilityLabel`; both E2E suites select on it.
- `knip:files` fails on files nothing imports, so each new file must be
  reachable from `src/app/**`.
- Consult **context7** before changing how `react-native-paper` is used —
  mandated by `ui/AGENTS.md`.
- ⚠️ `ui/AGENTS.md` is **stale** on the dependency inventory (it lists as
  removed several packages present in `package.json`, and omits `zod`,
  `react-native-ble-plx`, `i18n-js`). Treat `package.json` as truth for what is
  installed and `AGENTS.md` as truth for the *no-new-dependencies policy*. This
  feature adds none.

### 4.7 Files

| File | Change |
|---|---|
| `ui/src/screens/SettingsScreen.tsx` | section label + `<CameraSection>` between Logs and Language |
| `ui/src/components/CameraSection.tsx` | new — card, `InfoRow`s, four `CameraSettingRow`s |
| `ui/src/components/CameraSettingRow.tsx` | new — the single generic row (jscpd, §4.2) |
| `ui/src/services/http.ts` | `fetchCameraSettings`, `putCameraSettings` |
| `ui/src/services/ble.ts` | `queryCameraSettings`, `writeCameraSetting`, `CAM:` in the allowlist |
| `ui/src/constants/ble.ts` | `GET_CAM`, `SET_CAM:` builder, `CAM:` token |
| `ui/src/utils/camera-settings.ts` | new — pure token parser + serialiser |
| `ui/src/stores/camera-store.ts` | new — zustand + MMKV, keyed by device id |
| `ui/src/hooks/useCameraSettings.ts` | new — read/write orchestration, transport split |
| `ui/src/i18n/translations/en.ts`, `fr.ts` | copy + dictionary type |

### 4.8 Tests

Unit — co-located in `src/<dir>/__tests__/` per `jest.config.js`
(`roots: ['<rootDir>/src']`):
- `src/utils/__tests__/camera-settings.test.ts` — token parse/serialise round
  trip, unknown key ignored, out-of-range rejected.
- `src/stores/__tests__/camera-store.test.ts` — per-device isolation, persistence
  partialize, device response overriding the cache.

## 5. Commit Plan

1. `feat(ui): add camera settings client` — http + ble services, constants,
   pure parser util.
2. `feat(ui): add camera settings store` — zustand + MMKV, keyed by device.
3. `feat(ui): add camera controls to settings` — `CameraSection` +
   `CameraSettingRow`, wired into `SettingsScreen`.
4. `feat(ui): translate camera controls` — en + fr + dictionary type.
5. `test(ui): cover camera settings parsing and store` — unit tests.
6. `test(e2e): camera settings journeys` — §6.

## 6. E2E Test Plan

**Playwright** (`ui/tests/e2e/web/tests/`), modelled on
`settings-transport-switch.spec.ts` — the closest template, since it reads a
`SegmentedButtons` picker and asserts both hints and failure paths. Selectors
are `page.getByLabel(…, { exact: true })` / `getByText(…, { exact: true })`;
Paper's `SegmentedButtons` renders segments as `aria-label` on web
(`settings-transport-switch.spec.ts:34-36`).

- `camera-settings.spec.ts` — open Settings with a paired device, assert the
  four controls render with defaults from the device; change light frequency;
  assert the request goes out and the new value sticks.
- `camera-settings-rejection.spec.ts` — device answers 400; assert the control
  reverts to the value in force and the user is told, with no stuck state.

Prism serves the OpenAPI contract but is **stateless**, so the stateful journey
needs a handler added to `ui/tests/e2e/web/tests/helpers/provisioning-stub.ts`
— one closure backs both the Web Bluetooth and HTTP surfaces off a shared
`state` object (`:50-60`), which is what gives BLE/HTTP parity coverage for free.

**Maestro** (`ui/tests/e2e/android/flows/`), modelled on `theme-toggle.yaml`:
- `settings-camera-controls.yaml` — assert the section and its four controls are
  present and labelled. Flows must be **stateless-bench safe**: assert only what
  holds both for a fresh install and a remembered device
  (`settings-wifi-provisioning.yaml:12-16`); anything needing staged state goes
  to Playwright. Selectors match `accessibilityLabel` (Android
  `contentDescription`) — Maestro's `id:` would not match, as there are no
  testIDs.

## 7. Examples

- `ui/src/components/LanguageSection.tsx:32-48` — the canonical
  `SegmentedButtons` enum picker; `CameraSettingRow` follows its shape.
- `ui/src/components/ConnectionModePicker.tsx:146,207` — a segmented picker
  driving a device-side change, with pending/failure handling. The closest
  analogue to a camera control that can be rejected.
- `ui/src/stores/photos-store.ts:11-41` — the zustand + MMKV per-device store
  pattern `camera-store.ts` copies, including `partialize` and the
  module-level selector.
- `ui/src/services/http.ts:134` (`postCapture`) — the endpoint shape:
  zod schema, `withHttpRetries`, contractual non-2xx as an `Outcome`.
- `ui/src/screens/PhotosScreen.tsx:77-86` — the strict transport split, spelled
  out with its rationale. The camera panel follows the same rule.
- `ui/tests/e2e/web/tests/settings-transport-switch.spec.ts` — the Playwright
  template, and the reference for why a stateful journey needs the hand-written
  stub rather than Prism.
