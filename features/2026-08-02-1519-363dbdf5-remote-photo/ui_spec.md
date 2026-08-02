---
spec: ui
id: 2026-08-02-1519-363dbdf5-remote-photo
title: Remote photo capture over BLE with HTTP preview — UI Review
created: 2026-08-02
status: agreed
objection_count: 0
---

# UI Review — Remote photo capture over BLE with HTTP preview

## 1. Verdict

**Feasible — no objections.** The contract in `feature.md` §2, `contracts/ble/gatt-profile.yaml`
(the `CAPTURE` opcode + `PHOTO:<id>` / `PHOTO_FAILED` tokens) and
`contracts/http/openapi.yaml` (`GET /photos/{id}`) is implementable in the existing
Expo / React-Native app with **no new npm dependency**, **no new design-system token**,
and **no breaking change to an existing flow**.

Why it lands cleanly on the current tree:

- **BLE surface is already generic.** `sendCommand` (`ui/src/services/ble.ts:160`) and
  `subscribeStatus` (`ble.ts:173`) both branch on `Platform.OS === 'web'` internally, so a
  `capturePhoto` writer and a `subscribePhotoEvents` reader get the Web Bluetooth transport for
  free — exactly how `scanWifi` / `subscribeWifiProvisioning` were added by the previous
  feature. No `.web.ts` platform file, no duplicated code path.
- **Two Status listeners are already a solved problem.** `useDeviceBleSession` and `WifiSetup`
  both subscribe to the Status characteristic today; the web arm refcounts one shared CCCD
  through the `statusFanouts` map (`ble.ts:1056-1184`) and the native arm creates independent
  monitors. The Photos screen can therefore add a second Status subscriber without muting the
  always-mounted session subscriber.
- **The always-mounted session is the right home for `PHOTO:<id>`.** `AppShell` renders a
  `DeviceBleSession` for *every* bluetooth device (`AppShell.tsx:70-74`), not just the selected
  tile. That is what makes the contract's "a button-press capture must land in the Notification
  Center even when the user is on another screen" requirement satisfiable — a subscription owned
  by the Photos screen alone would miss it.
- **Notification Center reuse.** `useNotificationsStore.push(kind, title)`
  (`stores/notifications-store.ts:27`) already persists through MMKV and caps at 50 items. This
  feature adds exactly one new `NotificationKind` (`'photo'`); `kindIcon` / `kindColor` in
  `NotificationCenter.tsx:19-46` are exhaustive switches with no `default`, so `tsc --noEmit`
  forces both arms to be filled — no silent gap.
- **Persistence across restarts.** `utils/mmkv.ts` exports a `zustandStorage` adapter already
  used by the notifications store. The "latest known identifier" is one more small persisted
  zustand store on the same backend — no new storage mechanism.
- **Navigation is a genuine addition but a small one.** `src/app/` currently holds only
  `_layout.tsx` (a `Slot`) and `index.tsx`, and `NavRail.tsx:34-41` renders a single, hardcoded,
  **non-navigating** Settings item. Adding Photos means one new expo-router route
  (`src/app/photos.tsx`) plus `useRouter()` / `usePathname()` wiring in the rail. This is
  additive: the Settings item keeps its label and visible text, so every existing selector
  (Playwright `page.getByLabel('Settings').getByText('Settings')`, Maestro `tapOn: 'Settings'`)
  keeps matching.
- **Preview without a new dependency.** `expo-image` was deliberately removed (`ui/AGENTS.md`
  "Removed"), and it is not needed: React Native's built-in `Image` with
  `source={{ uri }}` streams the JPEG straight into the platform decoder on iOS / Android and
  renders an `<img>` on `react-native-web`. The JPEG bytes never pass through JS, which is also
  the memory-safe answer to the large-photo open question (§5).
- **Latency.** The ≤500 ms budget is a *UI responsiveness* budget, not a round-trip budget: the
  capture control disables itself and shows an `ActivityIndicator` within the same frame as the
  tap. The multi-second device work (camera + JPEG encode + durable write) and the JPEG download
  sit behind that indicator and behind explicit client-side timeouts (§4.1), exactly as the
  firmware's multi-second Wi-Fi association does in `WifiSetup`.

### Round-1 re-review (after `@main`'s resolutions in `feature.md` §6)

Re-read against the updated `feature.md` and the current `esp32_spec.md` (still
`objection_raised` — catching up, but its three objections are already answered in `feature.md`
§6). **The plan below holds unchanged; the resolutions only strengthen it.** Nothing in
`esp32_spec.md` conflicts with it.

- **The softened fetch clause needs no plan change, because the app never relied on the strong
  one.** `canPreview` (§4.5) was already derived from `device.ip != null && wifiState ===
  'connected'` — not from BLE liveness — and those two fields are cleared by
  `clearedProvisionedState()` (`utils/wifi-provisioning.ts:38-45`) inside
  `useDeviceBleSession.endSession` (`useDeviceBleSession.ts:101-106`) on *every* session end:
  `GOING_TO_SLEEP`, a disconnect event, or a dead-link `PING`. That is the same moment the
  firmware runs `tearDownWifiAfterBleDisconnect()`, so the app's notion of reachability already
  tracks the device's awake session exactly. The preview falls back to the "needs Wi-Fi"
  degraded state on its own, and the app never issues a fetch against a torn-down LAN stack.
  **No attempt is made to keep the LAN alive after a BLE drop, and none is needed.**
- **The durable, never-reused per-photo counter removes a real (unstated) risk in the persisted
  store.** §4.4 persists the latest identifier across app restarts. Under the original wording
  that was only safe by assumption; now that identifiers are NORMATIVE-ly per-photo, never
  reused, and never overwritten, a stale persisted id can resolve to *the same photo* or to
  `404` (removed) — but never silently to a *different* image. This is exactly the
  wrong-photo failure mode `@esp32` raised in O-2, and it is now closed at the contract level
  rather than papered over in the app.
- **The `999999` saturation path needs no new UI.** It surfaces as an ordinary `PHOTO_FAILED`,
  which the plan already handles (§4.5 / §4.7). See §4.7 for why a generic message is still the
  right answer there.
- **`@esp32`'s timing estimate corroborates the timeouts.** Its §1 puts a `streamFile()`-served
  JPEG at ~2–6 s wall-clock over STA under BLE coexistence, comfortably inside
  `PHOTO_PREVIEW_TIMEOUT_MS` (20 s, §4.2), and confirms `Content-Length` is set from
  `File::size()`.

Known platform constraints that are **not** new and **not** blockers:

- **Web mixed content.** A web build served over HTTPS cannot load `http://<device-ip>/photos/42`
  into an `<img>`, the same way it cannot `fetch('http://<ip>/health')` today. The constraint is
  inherited from the existing HTTP path, not introduced here; the web E2E harness stubs
  `window.fetch` / the image response for the same reason.
- **`Image` gives no HTTP status on failure.** See §4.5 — this is why the preview reports one
  generic failure with a Retry affordance rather than distinguishing `400` / `404` / `503`.

Positions taken on the UI-owned open questions in `feature.md` §5 are in §4.7.

## 2. Active Objections

None. Every question the UI review needed answered is already pinned in `feature.md` §2 or
`contracts/`:

- **Identifier wire form.** `feature.md` §2 *Photo identifier (NORMATIVE)* + openapi
  `^[0-9]{1,6}$` pin an unpadded decimal on the wire, a zero-padded 6-digit *file* stem that the
  app never sees, and "a padded value MUST be accepted as equivalent … MUST NOT be produced".
  That is a complete parse/emit rule: parse with `Number.parseInt(tail, 10)`, emit
  `/photos/${id}` unpadded.
- **`PHOTO:<id>` splitting.** `feature.md` §2 and gatt-profile.yaml lines 108-112 both say split
  on the **first** `:` only, mirroring the `WIFI_READY:` rule the app already implements at
  `ble.ts:386`. No new parsing convention.
- **Exactly-one-notification-per-attempt.** `feature.md` §2 *Capture (both triggers)* guarantees
  one `PHOTO:<id>` **or** one `PHOTO_FAILED`, never both, and that a `CAPTURE` arriving while one
  is in flight is ignored with the in-flight attempt's notify serving as the reply. That makes
  a single in-flight flag on the Photos screen sufficient, and makes attributing a
  `PHOTO_FAILED` to the app's own request correct.
- **Durability before announcement.** `PHOTO:<id>` is emitted *only after* durable storage, so
  the app may fetch immediately without a retry-on-404 dance.
- **Identifier uniqueness and lifetime** *(pinned in round 1)*. `feature.md` §2 *Photo
  identifier* now states the counter is per-photo, never reused, never overwritten, durable
  across power loss, and saturating (not wrapping) at `999999`. That is everything the persisted
  latest-photo store (§4.4) needs to be safe.
- **Reachability model** *(softened in round 1)*. `feature.md` §2 *App: fetching and preview*
  now requires the device to be awake with Wi-Fi/HTTP up, and explicitly does not change the
  deep-sleep / LAN-teardown power policy. The app's existing reachability fields already encode
  precisely that (§1, Round-1 re-review).
- **Client-side timeout ownership.** `feature.md` §2 explicitly delegates the value to
  `ui_spec.md`; it is pinned in §4.1.
- **Unknown tokens.** The existing "app MUST ignore tokens it does not recognise" rule covers a
  malformed `PHOTO:` tail, so a defensive parser can return `null` rather than needing a new
  error token.

## 3. Resolved Objections

None — `@ui` raised no objection in either round.

For traceability: round 1 changed `feature.md` in response to `@esp32`'s O-1…O-3 (per-photo
identifier, durable counter with a saturating ceiling, and the softened HTTP-reachability
clause). None of the three required a UI objection or a plan change — the first two close a
correctness risk in the app's persisted identifier, and the third matches behaviour the app
already had. The affected wording in §1, §4.4, §4.5 and §4.7 was updated to cite the resolved
clauses instead of assuming them.

## 4. Implementation Plan

A plan (not code) for the `@ui` side. Every path is real and every token/endpoint reference is
normative in `feature.md` §2 + `contracts/`.

### 4.1 `src/constants/ble.ts` — opcode, tokens, capture timeout

- Extend `BLE_COMMANDS` (currently lines 29-48) with `CAPTURE: 'CAPTURE'` — a bare string, **not**
  a function, because the contract forbids an argument (a `CAPTURE` with a trailing argument is
  malformed and silently ignored by the device). It sits beside the other argument-less opcodes
  (`SCAN_WIFI`, `START_AP`, `STATUS`, `GET_PREF`).
- Extend `BLE_PAYLOAD_TOKENS` (lines 50-99) with:
  - `PHOTO: 'PHOTO'` — prefix for `PHOTO:<id>`; the app splits on the first `:` only.
  - `PHOTO_FAILED: 'PHOTO_FAILED'` — bare token, matched by strict equality.
- Add **`PHOTO_CAPTURE_TIMEOUT_MS = 15_000`** as a named export.

  **Rationale for 15 s** (this is the `feature.md` §2 "client-side timeout" made concrete): the
  device-side work is a camera frame grab, a JPEG encode, and a durable write to storage —
  sub-second to a few seconds in practice. 15 s leaves generous headroom for a slow storage
  flush and for BLE notify latency while still being short enough that a user is not left
  staring at a spinner. It is deliberately **much** shorter than `WIFI_CONNECT_TIMEOUT_MS`
  (70 s, line 108), which has to cover the firmware's 60 s Wi-Fi association window — capture has
  no comparable long pole. It also covers the "ignored because a capture is already in flight"
  case: the in-flight attempt's single notification is the reply, and it arrives well inside the
  window. Expiry is treated exactly like `PHOTO_FAILED` (§4.5), which is what makes a new app
  build safe against old firmware that never emits either token.

### 4.2 New `src/utils/photos.ts` — pure token / URL helpers

Mirrors `src/utils/wifi-provisioning.ts`: no React, no RN import, so it is unit-testable in
isolation and reusable by both the service layer and the screen.

- `PHOTO_ID_PATTERN = /^[0-9]{1,6}$/` — the openapi path-parameter pattern, verbatim.
- `parsePhotoToken(payload: string): PhotoEvent | null` where
  `type PhotoEvent = { kind: 'photo'; id: number } | { kind: 'failed' }`:
  - `payload === 'PHOTO_FAILED'` (strict equality) → `{ kind: 'failed' }`.
  - `payload.startsWith('PHOTO:')` → take the tail after the **first** `:` (`indexOf(':')` +
    `slice(i + 1)`, the `subscribeLogStartRefused` / `WIFI_READY:` shape at `ble.ts:386`), test it
    against `PHOTO_ID_PATTERN`, and return `{ kind: 'photo', id: Number.parseInt(tail, 10) }`.
    `Number.parseInt` is what makes a padded `PHOTO:000042` normalise to `42` — the contract's
    "MUST be accepted as equivalent" rule.
  - Anything else — including a malformed tail (`PHOTO:abc`, `PHOTO:1234567`, the empty
    `PHOTO:`, or `PHOTO:12:34` whose tail fails the pattern) — returns `null` and is dropped
    under the existing "ignore unrecognised tokens" rule.
- `photoUrl(baseUrl: string, id: number): string` → `` `${baseUrl}/photos/${id}` ``. Template
  interpolation of a `number` can never re-introduce zero padding, which is the contract's "MUST
  NOT be produced" side. No query parameters are appended — openapi states the request has none.
- `PHOTO_PREVIEW_TIMEOUT_MS = 20_000` — client-side ceiling on the JPEG load (§4.5). RN `Image`
  has no timeout of its own and does **not** go through `fetchWithTimeout` / `withHttpRetries`,
  so the screen arms its own. 20 s matches the last rung of the existing
  `HTTP_TIMEOUTS_MS` ladder (`services/http-retry.ts:5`), keeping one coherent notion of "the
  device has had long enough", and leaves ample headroom over the ~2–6 s that `esp32_spec.md` §1
  estimates for a `streamFile()`-served JPEG over STA under BLE coexistence.

### 4.3 `src/services/ble.ts` — one writer, one subscription, one extension

Added beside the Wi-Fi provisioning block (lines 311-395), reusing `sendCommand` /
`subscribeStatus` so the Web Bluetooth arm needs no new code.

- `capturePhoto(deviceId: string): Promise<void>` — `sendCommand(deviceId, BLE_COMMANDS.CAPTURE)`.
  A thin wrapper exactly like `scanWifi` (`ble.ts:325`).
- `subscribePhotoEvents(deviceId, { onPhoto, onFailed }): StatusSubscription` — delegates decoding
  to `parsePhotoToken` and dispatches; every other Status payload is ignored. Returns the
  `StatusSubscription` from `subscribeStatus`, so callers can `await sub.ready` before writing
  `CAPTURE`. **Awaiting `ready` is mandatory** — the previous feature's bug was writing
  `SCAN_WIFI` before the CCCD was armed and losing the reply notify (`ble.ts:20-25`,
  `WifiSetup.tsx:263-270`); `CAPTURE` → `PHOTO:` has the identical race.
- **Extend `subscribeStatusTokens`** (lines 264-294) to also forward `PHOTO:`-prefixed payloads
  and the exact `PHOTO_FAILED`. This is what feeds the always-mounted session (§4.4) and also
  makes capture traffic count toward its `linkProven` proof-of-life heuristic.

### 4.4 New `src/stores/photos-store.ts` + `src/hooks/useDeviceBleSession.ts` — record, notify, persist

**Ownership split (important, and the reason the plan reads this way):** the *session* owns
persistence and the Notification Center entry; the *screen* owns only in-flight UI. Nothing is
recorded twice.

- **`src/stores/photos-store.ts`** — a zustand store persisted through the same MMKV
  `zustandStorage` adapter as the notifications store, `name: 'photos'`, with
  `partialize` keeping only the data:

  ```ts
  latestByDeviceId: Record<string, number>
  setLatestPhotoId: (deviceId: string, id: number) => void
  ```

  Keyed by device id rather than a single global value: the app already supports several
  remembered devices (`AppShell.tsx:70`), and showing device A's photo on device B's Photos screen
  would be wrong. `selectLatestPhotoId(state, deviceId)` is the read selector, mirroring
  `selectUnreadCount` (`notifications-store.ts:57`). Persistence is what satisfies "re-opening the
  Photos screen with HTTP reachability shows the last known photo without a fresh notification".

  Persisting an identifier is only sound because round 1 made the counter per-photo, never
  reused, and durable across power loss (`feature.md` §2 *Photo identifier* → *Uniqueness* /
  *Durability*). A stale entry can therefore resolve to the same photo or to `404`, never to a
  different image, so the store needs no expiry, no generation tag, and no validation on read.

- **`useDeviceBleSession.ts`** — inside the existing `subscribeStatusTokens` callback
  (lines 179-190), after `linkProven = true`, run `parsePhotoToken(token)`:
  - `{ kind: 'photo', id }` → `setLatestPhotoId(deviceId, id)` **and**
    `pushNotification('photo', translate('photos.notification', { name: device.short, id }))`.
    Because this hook is mounted for every bluetooth device regardless of the visible screen, it
    covers app-triggered *and* button-triggered captures identically — which is precisely what
    the contract asks for, and which the app could not otherwise distinguish.
  - `{ kind: 'failed' }` → `console.warn` only, no store write, no Notification Center entry
    (§4.7).

### 4.5 New `src/screens/PhotosScreen.tsx` + `src/app/photos.tsx` — the Photos surface

`src/app/photos.tsx` is a three-line route file mirroring `src/app/index.tsx` — it renders
`<PhotosScreen />` and nothing else, keeping route files free of logic per the expo-router
convention already in the tree.

The screen picks its device the same way `SettingsScreen.tsx:30` does
(`selectedDevice ?? devices[0] ?? null`) via `useDevicesPanel()`, and derives two **independent**
capability flags — which is the literal shape of the contract's "capture and preview degrade
independently":

- `canCapture = device?.btState === 'connected'` (BLE link present).
- `canPreview = device?.ip != null && device.wifiState === 'connected'` (HTTP reachability, the
  same predicate the rest of the app uses for a green Wi-Fi glyph).

`canPreview` is deliberately *not* expressed in terms of the BLE link, but it does track the
device's awake session, which is what round 1's softened clause asks for: `endSession`
(`useDeviceBleSession.ts:88-106`) applies `clearedProvisionedState()` on sleep, disconnect, or a
dead-link `PING`, wiping `ip` and `wifiState` at the same moment the firmware tears its LAN
stack down. So a sleeping or disconnected device falls into the "needs Wi-Fi" state
automatically, with no polling and no fetch against a dead server — and a device that is awake
on Wi-Fi keeps serving previews whether or not a capture is in flight.

**Layout, top to bottom — nothing else, per the contract:**

1. `AppBar` with `translate('photos.title')` (same component `SettingsScreen.tsx:65` uses).
2. The preview area, an `M3Card` rendering exactly one state:
   - **loading** — `ActivityIndicator` (`react-native`, as at `WifiSetup.tsx:314`) +
     `photos.loading`.
   - **photo** — RN `Image` with `source={{ uri: photoUrl('http://' + device.ip, id) }}`,
     `resizeMode="contain"`, a fixed aspect-ratio box so layout never jumps between states, and
     `accessibilityLabel={translate('photos.previewLabel', { name: device.short })}`.
   - **empty** — `photos.empty` when no identifier is known yet. This is the §4.7 position: the
     screen never guesses an identifier and never enumerates device storage.
   - **needs Wi-Fi** — `photos.needsWifi` when an identifier is known but `canPreview` is false.
   - **error** — `photos.loadFailed` plus a `photos.retry` affordance, following the
     `Pressable` + `accessibilityLabel` retry shape at `WifiSetup.tsx:335-344`.
3. A single capture control: Paper `Button mode="contained"`, `icon={mapIcon('photo_camera')}`,
   `accessibilityLabel={translate('photos.capture')}`, disabled while a capture is in flight or
   when `canCapture` is false (with `photos.needsBle` as the explanation). While in flight it is
   replaced by an `ActivityIndicator` + `photos.capturing`, mirroring `WifiSetup.tsx:442-458`.

**Capture flow:**

1. On mount, `subscribePhotoEvents(device.id, …)`; `await sub.ready` before any `CAPTURE` write
   (§4.3). Cleanup removes the subscription and clears both timers.
2. Tap → set in-flight, arm `setTimeout(PHOTO_CAPTURE_TIMEOUT_MS)`, `void
   ble.capturePhoto(device.id).catch(…)`. A write rejection is treated as a failure immediately.
3. `onPhoto(id)` → clear the timer and the in-flight flag. The screen does **not** write the
   store or push a notification — the session already did (§4.4), and the preview re-renders
   automatically because it reads `selectLatestPhotoId(state, device.id)`. That store
   subscription is also what delivers the contract's "already on the Photos screen when
   `PHOTO:<id>` arrives → refresh automatically", for a button-triggered capture just as much as
   an app-triggered one, with no extra wiring.
4. `onFailed()` **or** timer expiry → clear in-flight and show `photos.captureFailed` inline on
   the screen. Gated on "a capture was in flight", so a failed *button* capture while the user
   sits on the Photos screen is silent — matching "surface a capture-failure message … when the
   app initiated the capture".

**Preview load:**

- `onLoadStart` arms `setTimeout(PHOTO_PREVIEW_TIMEOUT_MS)`; `onLoad` clears it; `onError` or
  expiry moves to the error state.
- **No HTTP status granularity.** RN `Image`'s `onError` does not expose the response status, and
  a preflight `fetch` purely to read it would download a potentially large JPEG twice. All three
  documented failures (`400` malformed — unreachable in practice since the app only ever emits an
  id it parsed against `PHOTO_ID_PATTERN`; `404` gone; `503` storage down) therefore collapse to
  one `photos.loadFailed` message plus Retry. Retry re-mounts the `Image` via an incrementing
  `key` nonce rather than appending a cache-busting query parameter, because openapi states the
  request has no query parameters. Round 1 makes identifiers NORMATIVE-ly distinct per capture,
  so the normal journey never re-requests a cached URL at all and the nonce only matters for an
  explicit retry of the same id.
- **Determinate progress is deliberately not implemented.** `@esp32`'s review notes that
  `streamFile()` advertises `Content-Length` and that the app therefore *could* show determinate
  progress; this spec still chooses not to. Reading that header from JS means fetching the
  response in JS, which means buffering the JPEG (250–500 KB, up to the firmware's 1 MiB
  `MAX_JPEG_SIZE` cap) before it can be displayed — the exact memory cost §4.7 avoids by letting
  the platform loader stream it. The header's real consumer is that loader, which uses it to
  reject a truncated body. An indeterminate `ActivityIndicator` over a 2–6 s load is the
  design-system-correct surface, and the 20 s ceiling bounds the pathological case.

### 4.6 Supporting edits

- **`src/types/notification.ts`** — add `'photo'` to the `NotificationKind` union (line 5).
- **`src/components/NotificationCenter.tsx`** — add the `'photo'` arm to `kindIcon` (→
  `'photo_camera'`) and `kindColor` (→ `t.primary`, a positive event, distinct from the muted
  `t.onSurfaceVar` used for passive states). Both switches are exhaustive with no `default`, so
  omitting either fails `tsc --noEmit`.
- **`src/constants/icons.ts`** — add `photo_camera: 'camera'` to `ICON_MAP`. Already in the
  MaterialCommunityIcons family wired through `paperSettings.icon` (`app/_layout.tsx:10-14`) —
  no new asset, no new font.
- **`src/components/NavRail.tsx`** — replace the single hardcoded item (lines 33-42) with a small
  array rendered in order: **Photos first, Settings second** (the rail is a top-anchored column,
  so first-rendered is visually above — the contract's "directly above Settings"). Wire
  `useRouter()` + `usePathname()` from expo-router: `onPress` pushes `/photos` or `/`, and the
  `navIndicator` pill background (`t.secCont`) becomes conditional on the active route instead of
  unconditional. Both items keep an `accessibilityLabel` and their visible `Text`, so existing
  Settings selectors are untouched.
- **i18n** — a new `photos` block in `src/i18n/translations/en.ts` and `fr.ts`, mirrored in the
  `TranslationDictionary` type (`en.ts:167-320`) so `tsc --noEmit` stays strict:
  `title`, `capture`, `capturing`, `captureFailed`, `loading`, `loadFailed`, `retry`, `empty`,
  `needsWifi`, `needsBle`, `previewLabel`, `notification`. The "no device selected" case reuses
  the existing `settings.noDeviceSelected` / `settings.openDevicesHint` strings rather than
  duplicating them.

### 4.7 Positions on the `feature.md` §5 open questions owned by `@ui`

Round 1 closed §5 — `@main` recorded all four of these as accepted. They are kept here as the
rationale behind the plan.

- **Latest-photo discovery — the empty state is acceptable; no `GET /photos/latest`.** A fresh
  install with reachability but no prior `PHOTO:<id>` shows `photos.empty` plus a working capture
  control, and one tap resolves it. Adding a discovery endpoint would grow the HTTP contract and
  push the device toward enumerating storage, which the feature's own "no gallery, no browsing"
  scope rules out. The persisted store (§4.4) already removes the only painful case — a restart
  losing a photo the user just took. `@esp32` reached the same conclusion from the other side,
  and noted that once the NVS counter exists the endpoint would be cheap **provided it reads the
  counter rather than scanning the directory**. If it is ever wanted, that is the constraint the
  follow-up must carry; nothing in this plan depends on it.
- **Failure granularity — one opaque `PHOTO_FAILED` is sufficient.** Every failure cause
  (camera, storage unavailable, storage full, write error) leads to the same user action: try
  again, and if it keeps failing, check the device. A reason code would let the app phrase a
  nicer sentence but would not change what the user does, and it would widen the token vocabulary
  for the whole ecosystem. `@esp32` confirms each cause is already logged distinctly device-side
  and reachable over BLE log streaming, which is the right place for it. If the "storage full"
  case later proves common enough to warrant actionable guidance, it can be added as a follow-up
  token without breaking this app build (unrecognised suffixes are already ignored).
- **Counter saturation at `999999` needs no dedicated UI.** Round 1 pins that a capture past the
  ceiling is refused and reported as `PHOTO_FAILED`. The app therefore shows its generic
  `photos.captureFailed` message and stays usable, which is the correct outcome: the condition is
  permanent, unrecoverable from the app, and indistinguishable to the user from any other capture
  failure. A dedicated message would be the one case where a reason code earns its keep — but at
  a million photos on one device it is not worth a contract axis, and the device logs it
  distinctly for whoever is diagnosing.
- **No Notification Center entry for `PHOTO_FAILED`, including button-triggered ones.** A device
  in a persistent failure state (storage full, camera not responding) emits `PHOTO_FAILED` on
  every button press and would bury the panel — the same reasoning already applied to the
  repeated link-bring-up failure at `useDeviceBleSession.ts:110-113`, which deliberately logs to
  the console instead of the panel. The Notification Center stays a record of things that
  *happened* (a photo now exists); a failure the user did not initiate and cannot act on from
  the app is a `console.warn`.
- **Large-photo transfer — safe on the app side, with the resolution decision left to
  `@esp32`.** The app never holds the JPEG in JS: RN `Image` streams the response into the
  platform decoder (and `react-native-web` into an `<img>`), so app-side memory scales with the
  *decoded preview*, not the transfer, and no base64 or blob round-trip doubles it. This is
  precisely why the plan rejects a `fetch`-then-data-URI approach. The remaining risk is entirely
  device-side — whether the web server can serve the configured resolution within
  `PHOTO_PREVIEW_TIMEOUT_MS` (20 s) — and belongs to `esp32_spec.md`. If it cannot, the app
  degrades gracefully to `photos.loadFailed` + Retry rather than hanging or crashing.

### 4.8 Tests

- **New `src/utils/__tests__/photos.test.ts`** — `parsePhotoToken`: `PHOTO:42` → `42`;
  `PHOTO:0` → `0`; `PHOTO:000042` → `42` (padded accepted per contract); `PHOTO:999999` →
  `999999`; `PHOTO:1000000`, `PHOTO:abc`, `PHOTO:`, `PHOTO:12:34` → `null`; `PHOTO_FAILED` →
  `{ kind: 'failed' }`; `PONG` / `WIFI_FAILED` / `TRANSPORT:idle` → `null`. `photoUrl` emits an
  unpadded path and no query string.
- **`src/services/__tests__/ble.test.ts`** — extend the existing mock harness: `capturePhoto`
  writes base64 `CAPTURE` (no argument) to `BLE_UUIDS.COMMAND_CHARACTERISTIC`;
  `subscribePhotoEvents` forwards `onPhoto(42)` for `PHOTO:42`, `onFailed()` for `PHOTO_FAILED`,
  and ignores `PONG`; `subscribeStatusTokens` forwards both new tokens. Repeat a subset under the
  existing `Platform.OS = 'web'` describe block to exercise the Web Bluetooth arm.
- **`src/hooks/__tests__/useDeviceBleSession.test.ts`** — extend: a `PHOTO:42` token pushes
  exactly one `'photo'` notification and writes `latestByDeviceId['device-1'] = 42`; a
  `PHOTO_FAILED` pushes nothing and leaves the store untouched; either token sets `linkProven`
  (a subsequent drop yields `'sleeping'`, matching the existing assertion style).
- **New `src/stores/__tests__/photos-store.test.ts`** — set, overwrite, and per-device isolation.
- **New `src/screens/__tests__/photos-screen.test.tsx`** — with `@testing-library/react-native`
  (already a devDependency): tapping the capture control calls `ble.capturePhoto` and disables
  itself; `onPhoto` re-enables it and renders the `Image` with the expected `uri`;
  `PHOTO_CAPTURE_TIMEOUT_MS` expiry under fake timers re-enables the control and shows
  `photos.captureFailed`; `canPreview === false` renders `photos.needsWifi` while the control
  stays enabled; no known identifier renders `photos.empty`; and a device that loses `ip` /
  `wifiState` (the awake session ending) drops from the `Image` back to `photos.needsWifi` while
  keeping the persisted identifier — the unit-level counterpart of §6 web scenario 5.

## 5. Commit Plan

Ordered, atomic Conventional Commits. Each one keeps `yarn run check`
(`format:check` + `lint` + `typecheck` + `dup` + `knip:files`) green and jest passing. The
ordering is driven by two hard constraints: `tsc --noEmit` means a consumer may not reference a
translation key or type arm before it exists, and `knip:files` fails on a file nothing imports —
so every new file lands in the same commit as its first consumer.

1. **`chore(ui): add CAPTURE opcode and photo tokens`**
   - Files: `src/constants/ble.ts`
   - Add `BLE_COMMANDS.CAPTURE` (bare string, no argument), `BLE_PAYLOAD_TOKENS.PHOTO` /
     `PHOTO_FAILED`, and `PHOTO_CAPTURE_TIMEOUT_MS = 15_000` with the §4.1 rationale as a doc
     comment. No consumer yet — green.

2. **`feat(ui): add photo capture BLE helpers`**
   - Files: `src/utils/photos.ts` (new), `src/services/ble.ts`
   - New pure helpers (`parsePhotoToken` splitting on the first `:` and normalising a padded id
     via `Number.parseInt`, `photoUrl` emitting an unpadded path, `PHOTO_ID_PATTERN`,
     `PHOTO_PREVIEW_TIMEOUT_MS`); `capturePhoto` and `subscribePhotoEvents` as thin wrappers over
     `sendCommand` / `subscribeStatus` (web arm free); `subscribeStatusTokens` extended to
     forward `PHOTO:` and `PHOTO_FAILED`. `photos.ts` is imported by `ble.ts` in the same commit,
     so `knip:files` stays green.

3. **`feat(ui): add photo notification kind`**
   - Files: `src/types/notification.ts`, `src/components/NotificationCenter.tsx`,
     `src/constants/icons.ts`
   - Add `'photo'` to `NotificationKind`, fill the matching `kindIcon` / `kindColor` arms
     (exhaustive switches — omitting one fails typecheck), and map
     `photo_camera → 'camera'` in `ICON_MAP`.

4. **`feat(ui): add photos i18n keys`**
   - Files: `src/i18n/translations/en.ts`, `src/i18n/translations/fr.ts`
   - New `photos` block (`title`, `capture`, `capturing`, `captureFailed`, `loading`,
     `loadFailed`, `retry`, `empty`, `needsWifi`, `needsBle`, `previewLabel`, `notification`),
     mirrored in `TranslationDictionary`. Pure data, and it must precede every consumer so
     `tsc --noEmit` never sees a missing key.

5. **`feat(ui): record captured photos in session`**
   - Files: `src/stores/photos-store.ts` (new), `src/hooks/useDeviceBleSession.ts`
   - MMKV-persisted zustand store keyed by device id; the always-mounted session decodes
     `PHOTO:<id>` into a store write plus one `'photo'` Notification Center entry, and logs
     `PHOTO_FAILED` without notifying. This is the commit that makes button-triggered captures
     visible from any screen. Depends on 1–4.

6. **`feat(ui): add Photos screen and route`**
   - Files: `src/screens/PhotosScreen.tsx` (new), `src/app/photos.tsx` (new)
   - Preview area (`M3Card` + RN `Image`, with loading / empty / needs-Wi-Fi / error states) above
     a single Paper capture `Button`; independent `canCapture` / `canPreview` gating; own
     `subscribePhotoEvents` subscription awaiting `ready` before `CAPTURE`;
     `PHOTO_CAPTURE_TIMEOUT_MS` and `PHOTO_PREVIEW_TIMEOUT_MS` timers; every interactive element
     carrying an `accessibilityLabel` and zero `testID`s. The route file imports the screen, so
     `knip:files` stays green.

7. **`feat(ui): add Photos entry to nav rail`**
   - Files: `src/components/NavRail.tsx`
   - Render Photos above Settings from an ordered array, wire `useRouter()` / `usePathname()`, and
     make the `navIndicator` pill track the active route. Additive: the Settings item keeps its
     label and text, so existing web and Android selectors keep matching.

8. **`test(ui): cover remote photo capture`**
   - Files: `src/utils/__tests__/photos.test.ts` (new),
     `src/stores/__tests__/photos-store.test.ts` (new),
     `src/screens/__tests__/photos-screen.test.tsx` (new),
     `src/services/__tests__/ble.test.ts`, `src/hooks/__tests__/useDeviceBleSession.test.ts`
   - The full §4.8 matrix: token parsing (including the padded and malformed cases), the BLE
     writer/subscription on both native and web arms, session-side notify + persist, store
     isolation, and the screen's capture / timeout / degraded-state behaviour.

## 6. E2E Test Plan

Journeys live under `ui/tests/e2e/` — Playwright for web (`web/tests/`), Maestro for Android
(`android/flows/`) — extended per the `e2e-feature` skill. Fixtures reflect the pinned on-wire
contract: `CAPTURE` is a bare Command write, the reply is exactly one `PHOTO:<id>` or
`PHOTO_FAILED` Status notify, and `GET /photos/<id>` answers `image/jpeg` with a `Content-Length`.

### Web — `ui/tests/e2e/web/tests/photos-capture.spec.ts`

Extends the existing `installProvisioningBluetoothStub` harness in
`settings-wifi-provisioning.spec.ts:9-182`: the stub's Command `writeValueWithResponse` handler
gains a `CAPTURE` → `emit('PHOTO:42')` branch, and its `window.fetch` override gains a
`/photos/42` → `200 image/jpeg` (with `Content-Length`) branch.

1. **`02_nominal_capture` — app-triggered capture renders the preview.**
   - *User story*: from Photos, the user taps capture and sees the JPEG appear above the control.
   - *Simulated state*: BLE stub answers `CAPTURE` with `PHOTO:42`; fetch stub serves
     `/photos/42` as `image/jpeg`.
   - *Assertions*: nav shows **Photos above Settings**; tapping Photos routes to the screen;
     `getByLabel('Take a photo')` is enabled, disables on tap, re-enables after the notify; an
     `<img>` whose `src` ends in `/photos/42` — **unpadded**, proving the wire form — becomes
     visible; the Notification Center gains one "new photo" entry.
2. **`02_nominal_capture` — button-triggered capture updates the app from another screen.**
   - *User story*: the device shutter is pressed while the user is on Settings; the app still
     records it.
   - *Simulated state*: the stub emits an unsolicited `PHOTO:43` on Status; fetch serves
     `/photos/43`.
   - *Assertions*: the notification bell appears while still on Settings and the panel shows one
     "new photo" entry; navigating to Photos then renders `/photos/43` with no user action —
     covering the auto-refresh criterion.
3. **`03_robustness_and_limits` — `PHOTO_FAILED` and timeout leave the app usable.**
   - *User story*: a capture fails and the user can immediately try again.
   - *Simulated state*: the stub answers the first `CAPTURE` with `PHOTO_FAILED` and the second
     with silence (no notify at all, standing in for old firmware).
   - *Assertions*: the failure message appears on the Photos screen, the capture control is
     enabled again, **no** Notification Center entry was added, and the preview still shows the
     previously known photo; after the client-side timeout elapses on the silent attempt the
     control is usable again and the same failure message is shown.
4. **`03_robustness_and_limits` — no HTTP reachability degrades preview only.**
   - *User story*: BLE is up but the device has no IP; capture must still work.
   - *Simulated state*: the device never reports `WIFI_READY:`, so `wifiState` stays
     disconnected; the fetch stub is not asked for `/photos/*`.
   - *Assertions*: the preview area explains that Wi-Fi is required, the capture control stays
     enabled, a capture still yields a Notification Center entry, and no `/photos/*` request is
     issued.
5. **`03_robustness_and_limits` — the awake session ending degrades the preview.**
   - *User story*: the device goes to sleep while the user is on the Photos screen; the app must
     stop showing a preview it can no longer fetch, without erroring or hanging.
   - *Simulated state*: a photo is captured and previewed over a reachable device, then the BLE
     stub emits `GOING_TO_SLEEP` (the firmware tears down Wi-Fi/HTTP at the same moment).
   - *Assertions*: the preview area falls back to the "needs Wi-Fi" message, no further
     `/photos/*` request is issued after the token, and the screen neither crashes nor shows a
     load error — this is the acceptance surface for round 1's softened reachability clause.

### Android — `ui/tests/e2e/android/flows/photos-capture.yaml`

Mirrors the existing soft-assertion style of `settings-wifi-provisioning.yaml`: launch the app,
assert **Photos** is visible in the rail, `tapOn: 'Photos'`, and assert the capture control and
the empty-state message are visible on a device with no prior identifier — the
`01_system_ready` equivalent for this feature. Also re-asserts that `tapOn: 'Settings'` still
reaches the Settings screen, guarding the "no breaking change to existing flows" constraint.

Every assertion ties back to a `feature.md` §4 acceptance criterion and to the on-wire contract
in `contracts/`. Entry points: `pytest ui/tests/e2e -q` (web) and
`maestro test ui/tests/e2e/android` (mobile).

## 7. Examples

Existing code paths this spec mirrors — all verified in the tree, none inferred:

- **Command writer + Status subscription reuse** — `ui/src/services/ble.ts:160` (`sendCommand`,
  base64 on native / `encoder.encode` on web at `ble.ts:930-938`) and `ble.ts:173`
  (`subscribeStatus`, native monitor vs `subscribeStatusWeb` at `ble.ts:1164`). `capturePhoto` /
  `subscribePhotoEvents` are wrappers over these two, exactly as `scanWifi` (`ble.ts:325`) and
  `subscribeWifiProvisioning` (`ble.ts:367`) are.
- **First-`:` split convention** — `ble.ts:380-389` (`WIFI_READY:` via `indexOf(':')` +
  `slice(i + 1)`) and `ble.ts:406-416` (`subscribeLogStartRefused` via
  `startsWith(prefix)` + `slice(prefix.length)`). `parsePhotoToken` reuses the former shape, which
  is what the `PHOTO:<id>` contract prescribes.
- **`StatusSubscription.ready` before a reply-expecting write** — `ble.ts:19-29` and
  `WifiSetup.tsx:263-270`. The `CAPTURE` → `PHOTO:` race is identical to the `SCAN_WIFI` →
  `NETWORKS:` race that bug fixed, so the Photos screen awaits `ready` the same way.
- **Multiple Status subscribers on one link** — `ble.ts:1037-1184` (the refcounted web
  `statusFanouts`, with `invalidateStatusFanout` on link death). This is why the Photos screen may
  subscribe alongside `useDeviceBleSession` without muting it.
- **Always-mounted per-device session** — `ui/src/components/AppShell.tsx:70-74` renders a
  `DeviceBleSession` (`components/DeviceBleSession.tsx`) for every bluetooth device. That is the
  mount point that makes a button-triggered `PHOTO:<id>` observable from any screen.
- **Status-token → Device-state mapping** — `ui/src/utils/wifi-provisioning.ts:96-109`
  (`applyBleV2StatusToken`) plus its consumption at `useDeviceBleSession.ts:186-189`.
  `parsePhotoToken` follows the same pure-helper-in-`utils` shape and is unit-tested the same way
  (`utils/__tests__/wifi-provisioning.test.ts`).
- **Persisted zustand store over MMKV** — `ui/src/stores/notifications-store.ts:23-54`
  (`persist` + `createJSONStorage(() => zustandStorage)` + `partialize`) with the adapter at
  `ui/src/utils/mmkv.ts:8-19`. `photos-store.ts` is the same pattern with a smaller payload;
  `selectLatestPhotoId` mirrors `selectUnreadCount` (`notifications-store.ts:57`).
- **Notification kind extension** — `ui/src/types/notification.ts:5` (the union) and
  `ui/src/components/NotificationCenter.tsx:19-46` (exhaustive `kindIcon` / `kindColor` switches
  with no `default`). The `'sleeping'` kind added by the deep-sleep feature is the precedent this
  follows verbatim.
- **Screen composition** — `ui/src/screens/SettingsScreen.tsx` builds from `AppBar`,
  `SectionLabel`, `M3Card`, and a `ScrollView`, and selects its device with
  `selectedDevice ?? devices[0] ?? null` (line 30) via `useDevicesPanel()`. `PhotosScreen`
  reuses all of it.
- **Route file shape** — `ui/src/app/index.tsx` is a three-line default export wrapping
  `SettingsScreen`. `src/app/photos.tsx` is the same, under the `Slot`-based
  `src/app/_layout.tsx:83`.
- **Loading / failure / retry UI vocabulary** — `ui/src/components/WifiSetup.tsx:312-344`
  (`ActivityIndicator` + status text; failure text + labelled `Pressable` retry) and
  `WifiSetup.tsx:442-458` (spinner replacing the primary `Button` while in flight). The Photos
  screen reuses these shapes rather than inventing new ones, which also keeps `yarn run dup`
  honest about how little is actually new.
- **Client-side timeout for a device-paced operation** — `constants/ble.ts:101-108`
  (`WIFI_CONNECT_TIMEOUT_MS`) armed at `WifiSetup.tsx:154-159` and cleared on any terminal
  transition. `PHOTO_CAPTURE_TIMEOUT_MS` is the same mechanism with a much smaller value.
- **HTTP timeout ladder** — `ui/src/services/http-retry.ts:5-14` (`HTTP_TIMEOUTS_MS`,
  `HTTP_RETRY_DELAYS_MS`). Not used by RN `Image`, which is why `PHOTO_PREVIEW_TIMEOUT_MS`
  exists — but its 20 s last rung is what that value is calibrated against.
- **`accessibilityLabel`-only convention (zero `testID`s)** —
  `ui/src/components/DevicesSheet.tsx:81,98,106`, `WifiSetup.tsx:392,424,454`,
  `NotificationCenter.tsx:82,91,101,156`. Required because Maestro's `text:` matcher and
  Playwright's `getByLabel → aria-label` both depend on it; every new element here carries one.
- **Icon mapping** — `ui/src/constants/icons.ts` `ICON_MAP` + `mapIcon`, consumed through
  `paperSettings.icon` (`app/_layout.tsx:10-14`). `photo_camera → 'camera'` joins the existing
  MaterialCommunityIcons entries; no new asset.
- **Web Bluetooth Playwright fake** —
  `ui/tests/e2e/web/tests/settings-wifi-provisioning.spec.ts:9-182` already stubs
  `navigator.bluetooth` with the real GATT UUIDs, a command→notify dispatcher, and a
  `window.fetch` override. Adding a `CAPTURE` branch and a `/photos/<id>` response reuses that
  harness wholesale.
- **Maestro soft-assertion flow** —
  `ui/tests/e2e/android/flows/settings-wifi-provisioning.yaml` (launch →
  `extendedWaitUntil` → `tapOn` → `assertVisible`). `photos-capture.yaml` follows it exactly.
