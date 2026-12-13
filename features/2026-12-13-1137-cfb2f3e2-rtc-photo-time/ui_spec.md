---
id: 2026-12-13-1137-cfb2f3e2-rtc-photo-time
title: Dated photos — the camera keeps the phone's time and stamps every capture
spec: ui
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# UI Review

## 1. Verdict

The contract works in the app as written. It needs no new dependency, no new route and no
change to the MMKV schema. Round 2: §3 O1 is resolved (no "undated" marker, the existing fallback
stays). The UI mirrors the contract's narrowed UTC range `1704067200..2145916799` (2024-01-01Z ..
2037-12-31Z) in one place, `ui/src/utils/clock.ts`. Nothing blocks. §4 / §5 are the plan.

**Setting the time on every connection (fire-and-forget, both transports, web + native).**
- *BLE*: hook into `useDeviceBleSession` (`ui/src/hooks/useDeviceBleSession.ts`). That effect
  runs every time `btState` becomes `'connected'`, and it already subscribes to Status and fires a
  non-awaited `ble.queryStatus()`. A new `ble.setClock(deviceId, utc, utcOffset)` (+ a
  `BLE_COMMANDS.SET_CLOCK` builder in `ui/src/constants/ble.ts`, shaped like `SET_CAM`) is sent
  after `statusSub.ready`, as the contract asks. It is chained after the `queryStatus()` write
  instead of running alongside it. `sendCommandWeb` does not queue writes, and Chrome rejects a
  second `writeValueWithResponse` on the same characteristic while one is pending
  ("GATT operation already in progress"). Both writes stay `void`'d with `console.warn` on failure.
  Nothing awaits the echo, so capture, scan and provisioning are never delayed. On native the BLE
  path is the only path: `DeviceSession` hands `useDeviceBleSession` a `null` device while
  `onWifi`, and the two sessions are already mutually exclusive. So "Bluetooth never waits on
  Wi-Fi" holds without new code.
- *Wi-Fi (STA and hotspot, web and native)*: hook into `useDeviceEvents`
  (`ui/src/hooks/use-device-events.ts`). Its effect is keyed on `[deviceId, deviceIp, onWifi]`.
  `isWifiMode` covers both `wifi_sta` and `wifi_hotspot`, so it fires exactly once per Wi-Fi
  connection (new IP, mode switch, app start with a Wi-Fi device). Add
  `postClock(baseUrl, utc, utcOffset)` in `ui/src/services/http.ts`, modelled on
  `postBluetooth`: `POST` with query parameters, no body, no headers, so it is CORS-simple on web
  and needs no preflight. It goes through the same `fetchWithTimeout` that capture and `/photos`
  already use in hotspot mode, so it needs no special network binding. It makes one attempt with
  a short timeout and no retries (`retryDelaysMs: []`). It does not take `deviceLane.hold()`
  because it is background work, and its single short request costs a capture at most one
  round trip queued behind it.
- *Values*: `utc = Math.floor(Date.now() / 1000)`,
  `utc_offset = -new Date().getTimezoneOffset()`. `getTimezoneOffset()` returns *UTC − local*
  (Paris winter → `-60`), so the sign must be inverted to get the contract's "minutes east"
  (`+60`). Normalise `-0` to `0` so the BLE string never reads `-0`. Every real zone is a
  multiple of 15 within −720..840. A phone clock outside `1704067200..2145916799` is not sent at
  all: the device would refuse it anyway, so the app skips the request and logs a warning. One `utils/clock.ts` helper (`currentClockPayload()`) feeds both
  transports so they cannot drift.

**Reading the clock / `CLOCK:` token.** `subscribeStatusTokens` in `ui/src/services/ble.ts`
only forwards tokens on its allowlist, so `CLOCK:` must be added next to `CAM:`. The csv grammar
is the same as `CAM:` (split on the first `:` with `parseStatusToken`, then `,`, then the first
`=`). The pair-splitting loop now in `parseCameraSettingsToken` gets extracted into
`ui/src/utils/status-token.ts` and shared, because writing a second copy would fail jscpd.
`parseClockToken` returns `{ set: false }` or `{ set: true, utc, utc_offset }`. It returns
`null` for `set=1` without both numbers, and it ignores unknown keys. `handleStatusToken`
(`ui/src/utils/status-effects.ts`) stores the result on the device as a non-persisted
`clock?: ClockState`. The `POST /clock` 200 body (the same `ClockState`, checked with zod) is
stored the same way. `loadDevices` in `use-devices.ts` clears it
on load, as it already does for `connectionSwitch`, because the whole device record is persisted to
AsyncStorage and a stale clock state must not survive a relaunch. One read-only `InfoRow` in `ConnectionDetails` ("Device clock": local
time, or "Not set") answers "the app can tell whether the device knows the time". It adds no
new screen and no new request: `GET /clock` / `GET_CLOCK` get typed wrappers but no caller,
because the set's echo already carries the state.

**Consuming `taken_at` (photo index, library, timeline).**
- `PhotoIndexEntrySchema` in `http.ts` strips unknown keys today, so `taken_at` is dropped at
  the gate. Add `taken_at: z.number().int().min(UTC_MIN).max(UTC_MAX).optional().catch(undefined)`,
  where `UTC_MIN = 1704067200` and `UTC_MAX = 2145916799` come from `utils/clock.ts`. Checked with
  context7 against zod 4.4.3: an absent key gives `undefined`, and an out-of-contract value is
  discarded instead of failing the whole page. Without `.catch`, one bad entry would throw away
  every entry on the page, and the index is the archive's backbone. Do the same for
  `CaptureSuccessSchema`.
- `PhotoMeta` (`ui/src/types/photo.ts`) gains `taken_at?: number` (seconds, the wire name kept,
  as the camera-settings types do). This belongs in the "what the DEVICE says" half of that file,
  so `mergePhotos`' "page wins" rule picks it up without further changes. `firstSeenTs` stays
  untouched and stays the fallback.
- **No MMKV migration.** Entries already persisted under `photo-index` lack the optional field
  and read as `undefined`, which falls back to `firstSeenTs`. Nothing to version or rewrite, and
  these photos predate the feature and are undated by contract anyway.
- `buildTimeline` (`ui/src/utils/photo-timeline.ts`) groups and labels with one helper,
  `photoInstantMs(photo, firstSeenTs)`, which returns `photo.taken_at * 1000` when
  `taken_at !== undefined`, else `firstSeenTs[photo.id]` (never `taken_at * 1000 ?? …`,
  which yields `NaN`), in place
  of the bare `firstSeenTs[photo.id]` (day bucket and tile time label). Within a day it keeps the
  id-descending order: the id is the device's capture order, it matches `taken_at`, and it stays
  well-defined when several undated photos share a millisecond. Day headers, `monthTicks` and so
  `TimelineScrubber` follow for free. `LibraryScreen` is unchanged apart from what it already
  passes in.
- HTTP capture: `CaptureOutcome.captured` carries the optional `taken_at`. `notePhotoCaptured`
  gains an optional `takenAt` and writes it onto the `PhotoMeta` it upserts, even when the id was
  already first-seen through the SSE `PHOTO:` event. The date is the device's fact, not a
  first sighting.

**BLE-captured photos and live `PHOTO:<id>` announcements.** The token carries no date, as
agreed. `feature.md` §5 offers two fallbacks, and the app takes the second (its own clock when
it hears the token). The first, "dated by the next Wi-Fi listing", does not happen with the
current sync. `notePhotoCaptured` raises `latest` to the announced id, and `syncIndex`
refreshes with `after: latest`, so the next listing never returns that photo again. Making the
listing revisit those photos would cost a re-listing scheme for at most a few seconds of error
on a minute-precision label. That is out of proportion for a POC, so it is not done.

**`X-Photo-Taken-At`.** The app does not read it. Every place the app dates a photo already
carries `taken_at` in JSON (the list, the capture result). The photo bytes are fetched by URL
into `<Image>` / the file cache, where the header is not looked at. So the app adds no
dependency on `Access-Control-Expose-Headers`. The header does no harm, and the app does not
need it.

**Older firmware.** No `taken_at` → fallback. No `CLOCK:` answer → `clock` stays `undefined`
and the row is hidden. `POST /clock` 404 / failure → logged once, nothing shown. This matches
the contract's backward-compatibility rule.

## 2. Active Objections

None.

## 3. Resolved Objections

- Field: §1 Summary, "A photo taken while the camera does not know the time has no date, **and
  is shown as such**."
  Issue: this conflicts with §2 Behavior ("A photo without one keeps the app's existing
  fallback (when the phone first learned of it)") and with Acceptance Criteria ("…fall back to
  the app's existing behaviour"). "Shown as such" can be read as a visible "undated" marker on
  the tile and the day header, which is extra UI work: a new tile state, en/fr strings, a
  decision on which day bucket an undated photo goes in. The fallback reading means no visible
  change at all. The UI plan depends on which reading is meant.
  Proposal: keep the POC minimal and reword §1 to "…has no date from the device, and the app
  dates it as it does today (when it first learned of the photo)". No undated marker in the UI.
  If a marker is wanted, say so in §2 Behavior and the UI will add a subdued "approx." suffix
  on the tile time label only.
  Location: feature.md §1 Summary (last bullet)
  Resolution (round 2, human decision): no marker. An undated photo keeps the app's current
  fallback date (when it first learned of the photo). `feature.md` §1 now says so. No UI work
  beyond the fallback in §4.

## 4. Implementation Plan

- Files / modules:
  - **new** `ui/src/utils/clock.ts`. It holds the constants `CLOCK_UTC_MIN = 1704067200` and
    `CLOCK_UTC_MAX = 2145916799` (the contract range), `type ClockState = { set: false } | { set:
    true; utc: number; utc_offset: number }` and the following helpers:
    - `currentClockPayload(now = new Date())` returns `{ utc, utc_offset } | null`. It computes
      `utc = Math.floor(now.getTime() / 1000)` and `utc_offset = -now.getTimezoneOffset() || 0`,
      and returns `null` when `utc` is outside the range.
    - `parseClockToken(payload)` handles `CLOCK:<csv>` or the bare csv. It returns `null` unless
      the token is `set=0`, or `set=1` with both numbers in range, and it ignores unknown keys.
    - `photoInstantMs(photo, firstSeenTs)` returns `taken_at * 1000` when `taken_at` is defined,
      otherwise `firstSeenTs[id]`.
  - `ui/src/utils/status-token.ts`: new `parseCsvPairs(body): Map<string, string>` (split on
    `,`, then each pair on its first `=`, skipping empty keys). `ui/src/utils/camera-settings.ts`
    `parseCameraSettingsToken` is refactored onto it with no behaviour change.
  - `ui/src/constants/ble.ts`: `BLE_COMMANDS.GET_CLOCK`,
    `BLE_COMMANDS.SET_CLOCK(utc, utcOffset)` (builds `SET_CLOCK:<utc>,<utc_offset>`), and
    `BLE_PAYLOAD_TOKENS.CLOCK = 'CLOCK'`.
  - `ui/src/services/ble.ts`: `setClock(deviceId, utc, utcOffset)` and `queryClock(deviceId)`
    (thin `sendCommand` wrappers, like `writeCameraSetting` / `queryCameraSettings`). The
    `subscribeStatusTokens` allowlist gains a `CLOCK:` prefix branch beside `CAM:`.
  - `ui/src/services/http.ts`: `ClockStateSchema` (zod: `set` boolean; `utc` / `utc_offset`
    optional ints in range, refined so `set: true` requires both). `postClock(baseUrl, utc,
    utcOffset, options)` sends `POST /clock?utc=…&utc_offset=…` with no body and no headers (same
    shape as `postBluetooth`). It returns `ClockState | null`, where a 400, a 404, an
    out-of-contract status or a body that fails validation all give `null`, and only transport
    errors throw. `fetchClock(baseUrl)` is the `GET /clock` wrapper for parity and tests.
    `PhotoIndexEntrySchema` and `CaptureSuccessSchema` gain `taken_at` (in range, `.optional()
    .catch(undefined)`). `CaptureOutcome.captured` gains `takenAt?: number`.
  - `ui/src/types/photo.ts`: `PhotoMeta.taken_at?: number`, with the "no timestamp" doc comments
    rewritten (also in `http.ts` and on `firstSeenTs`, which is now "the fallback").
  - `ui/src/stores/photo-index-store.ts`: `notePhotoCaptured(deviceId, id, atMs, takenAt?)`.
    - It still never re-dates `firstSeenTs`.
    - When `takenAt` is given, it upserts `taken_at` onto the photo's `PhotoMeta`. That happens
      even if the id is already first-seen (the SSE `PHOTO:` usually wins the race), and keeps
      any known `bytes`.
    - `mergePhotos` is unchanged (the page wins).
  - `ui/src/utils/photo-timeline.ts`: `buildTimeline` uses `photoInstantMs` for the day bucket
    and the tile time label. The order within a day stays id-descending. The input signature is
    unchanged, because `taken_at` rides on `photos`.
  - `ui/src/hooks/useDeviceBleSession.ts`: after `statusSub` is created, it does
    `void statusSub.ready.then(() => ble.queryStatus(id)).catch(warn).then(() => sendClockBle(id))`.
    `sendClockBle` gets `currentClockPayload()`, skips when it is `null`, and calls
    `ble.setClock` with `.catch(warn)`. The STATUS write is serialised before SET_CLOCK
    (Web Bluetooth has no write queue). Nothing awaits the `CLOCK:` echo.
  - `ui/src/hooks/use-device-events.ts`: inside the existing `[deviceId, deviceIp, onWifi]`
    effect it calls `void postClock(baseUrl, …, { timeoutsMs:
    [CLOCK_SET_TIMEOUT_MS], retryDelaysMs: [] })`.
    - A defined result goes to `updateDevice(deviceId, { clock })` via `handlerRef`.
    - A failure is `console.warn` only.
    - A `cancelled` flag in the cleanup stops a late answer from patching a device that has
      left Wi-Fi.
  - `ui/src/constants/photos.ts` (or `ble.ts`, next to the HTTP budgets): `CLOCK_SET_TIMEOUT_MS
    = 3000`.
  - `ui/src/utils/status-effects.ts`: `handleStatusToken` gets a `CLOCK:` branch that calls
    `parseClockToken` and then `ctx.updateDevice(deviceId, { clock })`. It is not a notification
    and does not touch photo or log state.
  - `ui/src/types/device.ts`: `Device.clock?: ClockState`. `ui/src/hooks/use-devices.ts`
    `loadDevices` sets `clock: undefined`, beside `connectionSwitch: undefined`.
  - `ui/src/hooks/use-photo-capture.ts`: passes `outcome.takenAt` to `onCaptured(deviceId, id,
    takenAt)`. `ui/src/screens/LibraryScreen.tsx` `onCaptured` forwards it to
    `notePhotoCaptured`, and `PhotosScreen` does the same if it uses the callback (a
    signature-compatible optional arg).
  - `ui/src/components/ConnectionDetails.tsx`: one `InfoRow` (icon `clock-outline`, label
    `device.clock`). It shows the local time formatted with `Intl.DateTimeFormat(locale,
    { dateStyle: 'short', timeStyle: 'short' })`, or `device.clockUnset` when `set: false`. The
    row is omitted when `clock` is undefined, per the file's "omit, never placeholder" rule. It is
    rendered in both the Wi-Fi and Bluetooth branches.
  - `ui/src/i18n/translations/{en,fr}.ts` (+ the type in `en.ts`): `device.clock` ("Device
    clock" / "Horloge de l'appareil") and `device.clockUnset` ("Not set" / "Non réglée").
- Data layer: `ble.setClock` / `ble.queryClock`, `http.postClock` / `http.fetchClock`, the
  `CLOCK:` token through `handleStatusToken`, and `taken_at` through the existing index pipeline.
  The UI never calls `/clock` while BLE is the session, because the BLE and Wi-Fi hooks are
  mutually exclusive by `onWifi`.
- UI surface: no new screen or component. One read-only Paper `InfoRow` in Settings →
  Connection details. The Library timeline (day headers, tile times, scrubber month ticks) now
  uses the device's capture date when present.
- State & UX: fire-and-forget everywhere, with no spinner and no error surface: a lost set is
  silent and retried at the next connection (the contract). No added latency. The BLE write
  happens after the already-existing STATUS write, and the HTTP set is one short request that
  never holds the device lane. Undated photos keep today's first-seen date and have no marker
  (§3 O1). There is no MMKV migration and no persist version bump.
- Tests (jest, colocated `__tests__/`):
  - `src/utils/__tests__/clock.test.ts`:
    - offset sign (mocked `getTimezoneOffset` −60 → 60, 300 → −300, 0 / −0 → 0);
    - `utc` flooring;
    - out-of-range → `null` at `1704067199` and `2145916800`;
    - `parseClockToken` for `set=0`, `set=1` complete, `set=1` missing utc → `null`, unknown keys
      ignored, any order, out of range → `null`;
    - `photoInstantMs` precedence.
  - `src/utils/__tests__/status-token.test.ts` (`parseCsvPairs`) and the existing
    `camera-settings.test.ts`, kept green after the refactor.
  - `src/services/__tests__/http.test.ts`:
    - `postClock` URL / method, with no body and no `Content-Type`;
    - 200 → state, 400 / 404 / invalid → `null`;
    - `taken_at` parsed when present and absent, and an out-of-range value dropped without
      failing the page;
    - capture `takenAt`.
  - `src/services/__tests__/ble.test.ts`: `SET_CLOCK:<utc>,<offset>` payload, and `CLOCK:`
    forwarded by `subscribeStatusTokens`.
  - `src/hooks/__tests__/useDeviceBleSession.test.ts`: `SET_CLOCK` is written after `STATUS`, on
    every transition to `connected`, and never awaited. A rejected write does not end the session.
  - `src/services/__tests__/status-effects.test.ts`: `CLOCK:` → `updateDevice({ clock })`.
  - A new `src/hooks/__tests__/use-device-events.test.ts`: `postClock` is called once per Wi-Fi
    connection (an IP or mode change fires again), never in BLE mode, and a failure is silent.
  - `src/stores/__tests__/photo-index-store.test.ts`:
    - a persisted entry without `taken_at` still works;
    - `notePhotoCaptured` with `takenAt` upserts onto an already first-seen id without moving
      `firstSeenTs`;
    - a page carrying `taken_at` wins.
  - `src/utils/__tests__/photo-timeline.test.ts`: grouping and labels use `taken_at` over
    `firstSeenTs`, fall back when it is absent, and keep id order within a day.

## 5. Commit Plan

1. `refactor(ui): share status csv pair parser`: extract `parseCsvPairs` into
   `status-token.ts` and move `parseCameraSettingsToken` onto it, with tests.
2. `feat(ui): add clock payload and CLOCK: parser`: new `utils/clock.ts` (range constants,
   `ClockState`, `currentClockPayload`, `parseClockToken`) with unit tests.
3. `feat(ble): add SET_CLOCK and GET_CLOCK opcodes`: constants, `ble.setClock` / `queryClock`,
   and `CLOCK:` in the `subscribeStatusTokens` allowlist, with `ble.test.ts` cases.
4. `feat(http): add clock routes and photo taken_at`: `ClockStateSchema`, `postClock` /
   `fetchClock`, and `taken_at` on the index and capture schemas and `CaptureOutcome`, with
   `http.test.ts` cases.
5. `feat(ui): set device clock on every connection`: the BLE session (after STATUS) and the
   Wi-Fi events hook fire the set; `CLOCK:` goes into `handleStatusToken`; `Device.clock` is
   cleared on load; hook and status-effects tests.
6. `feat(ui): date photos by device capture time`: `PhotoMeta.taken_at`, `notePhotoCaptured`
   `takenAt` upsert, capture plumbing, `photoInstantMs` in `buildTimeline`, store and timeline
   tests.
7. `feat(ui): show device clock in connection details`: the `InfoRow` plus en/fr strings.

## 6. E2E Test Plan
> Filled by the `ui` agent once §2 objections are resolved (coordinated with `e2e`).

## Examples

`ui/examples/` does not exist in this checkout. The examples below are the existing app code
that this feature extends, each a pattern to copy rather than reinvent:

- `ui/src/hooks/useDeviceBleSession.ts`: per-BLE-connection effect: Status subscribe,
  fire-and-forget `queryStatus()` with `console.warn`. This is the hook point for `SET_CLOCK:`.
- `ui/src/hooks/use-device-events.ts`: per-Wi-Fi-connection effect keyed on
  `[deviceId, deviceIp, onWifi]` (STA + hotspot). This is the hook point for `POST /clock`.
- `ui/src/services/http.ts` `postBluetooth()`: bodiless, header-free, CORS-simple `POST`
  with documented outcomes returned instead of thrown. This is the template for `postClock()`.
- `ui/src/services/ble.ts` `subscribeStatusTokens()` / `writeCameraSetting()`: the
  token allowlist (`CAM:` branch) and a prefixed-opcode write. `CLOCK:` and `SET_CLOCK:` mirror them.
- `ui/src/constants/ble.ts` `BLE_COMMANDS.SET_CAM` / `BLE_PAYLOAD_TOKENS.CAM`: the opcode
  builder and token constant pattern.
- `ui/src/utils/camera-settings.ts` `parseCameraSettingsToken()` +
  `ui/src/utils/status-token.ts` `parseStatusToken()`: the `CAM:<csv>` grammar that
  `CLOCK:<csv>` reuses, with the pair splitter to be shared.
- `ui/src/utils/status-effects.ts` `handleStatusToken()`: the single token → device-state
  handler shared by both transports.
- `ui/src/stores/photo-index-store.ts` (`mergePhotos`, `dateNewcomers`, `notePhotoCaptured`)
  and `ui/src/types/photo.ts`: device mirror vs phone-side `firstSeenTs`. `taken_at` joins
  the mirror and `firstSeenTs` stays the fallback.
- `ui/src/services/photo-sync.ts` `syncIndex()`: incremental `after: latest` refresh. This is
  why live-announced photos keep their first-seen date (§1).
- `ui/src/utils/photo-timeline.ts` `buildTimeline()`: day grouping, tile labels and month
  ticks (feeds `ui/src/components/TimelineScrubber.tsx`, `ui/src/screens/LibraryScreen.tsx`).
- `ui/src/components/ConnectionDetails.tsx` + `ui/src/components/InfoRow.tsx`: read-only
  device facts, where the "Device clock" row goes.
- Tests to extend: `ui/src/services/__tests__/{ble,http,photo-sync,status-effects}.test.ts`,
  `ui/src/stores/__tests__/photo-index-store.test.ts`,
  `ui/src/utils/__tests__/{photo-timeline,status-token,camera-settings}.test.ts`.
