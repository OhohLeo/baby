---
spec: ui
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# UI Review

## 1. Verdict

**Feasible.** No new wire concept, and the two largest pieces reuse machinery that already
exists but is currently unreachable or implicit:

- `ble.writeSleep()` has existed since `ble-heartbeat-deep-sleep-status`
  (`ui/src/services/ble.ts:261`) and is called from **nothing but its own unit test** —
  that feature deliberately shipped the opcode without an affordance and named this
  follow-up. `GOING_TO_SLEEP` → `btState: 'sleeping'` + notification entry is already
  wired in `useDeviceBleSession.ts:235`.
- The two Wi-Fi paths already exist as separate private functions
  (`switchToHighViaHotspot` / `switchToHighViaSta`, `transport-switch.ts:110,162`). The
  feature's "Direct connection" / "Rejoin network" split is those two functions promoted
  to the public API — the choice between them stops being a platform sniff and becomes
  the user's.

The rename is wide (~35 files) but mechanical. The genuinely new code is: one HTTP client
function, one store, one parser, two rail components, one shared popover shell, and the
export module.

**One constraint discovered during review, recorded as a decision rather than an
objection** (it constrains the UI but does not contradict `feature.md`): see §4.3.

## 2. Active Objections

None.

## 3. Resolved Objections

None raised.

## 4. Implementation Plan

### 4.1 Files / modules

**New**
| File | Purpose |
| --- | --- |
| `ui/src/components/RailPopover.tsx` | Shared popover shell for both rail panels. |
| `ui/src/components/LogFeedButton.tsx` | Rail entry + unread badge. |
| `ui/src/components/LogCenter.tsx` | The log panel. |
| `ui/src/stores/logs-store.ts` | In-memory bounded log buffer + unread counter. |
| `ui/src/utils/log-parse.ts` | Bunyan line → typed record, failure-tolerant. |
| `ui/src/utils/export-logs.tsx` / `.web.tsx` | Platform-split export. |

**Renamed**
`EnergyModePicker.tsx` → `ConnectionModePicker.tsx` (+ its test).

**Changed (principal)**
`types/device.ts`, `utils/device-helpers.ts`, `services/transport-switch.ts`,
`services/http.ts`, `components/{NavRail,AppShell,AppBar,NotificationBell,NotificationCenter,ConnectionModal,ConnectionSteps,ConnectionIcons,ConnectionDetails,DevicesList,DeviceBleSession,LogsSection}.tsx`,
`hooks/{use-log-streaming,useDeviceBleSession,useSoftApJoin,use-devices}.ts`,
`utils/{connect-device,wifi-provisioning}.ts`, `screens/{SettingsScreen,PhotosScreen}.tsx`,
`constants/icons.ts`, `i18n/translations/{en,fr}.ts`.

### 4.2 Data layer

**`ConnectionMode`** replaces `EnergyMode` in `types/device.ts`:

```ts
export type ConnectionMode = 'off' | 'bluetooth' | 'wifi_direct' | 'wifi_network';
```

`Device.energyMode` → `connectionMode`, `Device.energySwitch` → `connectionSwitch`,
`EnergySwitchStep` → `ConnectionSwitchStep` (members unchanged).

The four modes map 1:1 onto `DeviceTransport` values the device already reports, which is
why this costs nothing on the wire:

| Mode | `currentTransport` | Entry point |
| --- | --- | --- |
| `off` | — (deep sleep) | `ble.writeSleep()` / `postSleep()` |
| `bluetooth` | `ble` \| `idle` | `POST /bluetooth` (bodiless — Amendment B16) |
| `wifi_direct` | `wifi_ap` | `START_AP` over BLE → `useSoftApJoin` |
| `wifi_network` | `wifi_sta` \| `wifi_hotspot` | `SWITCH:wifi` over BLE → STA confirm |

> `Transport = 'bluetooth' | 'wifi'` already exists and means *how the device was added*.
> `ConnectionMode` shares a member name but is a different axis — `DevicesList.tsx:26-41`
> deliberately keeps `handleRemove`/`handleDisconnect` on the `transport` axis, and that
> must not be "tidied up" during the rename.

**Migration.** Devices persist to AsyncStorage under `@devices` (`hooks/use-devices.ts:6`),
so stored records carry the old `'low'`/`'high'`. `normalizeDevice` (`device-helpers.ts:51-96`)
is the single choke point — load, add and update all pass through it. `energyModeOf`
becomes `connectionModeOf` and *remaps* rather than merely defaulting:

```ts
export function connectionModeOf(device): ConnectionMode {
  if (device.connectionMode) return device.connectionMode;
  if (device.energyMode === 'low') return 'bluetooth';
  if (device.energyMode === 'high') {
    return device.currentTransport === 'wifi_ap' ? 'wifi_direct' : 'wifi_network';
  }
  return device.transport === 'wifi' ? 'wifi_network' : 'bluetooth';
}
```
Legacy `'high'` splits on the persisted `currentTransport`, defaulting to `wifi_network` —
the only Wi-Fi mode every platform can reach. Add a companion `isWifiMode(mode)`; most
call sites want "any Wi-Fi", not the specific variant, and spelling the union out in
twenty places is how this drifts.

**`transport-switch.ts`.** `switchToLow` → `switchToBluetooth` (body unchanged, including
the functional-`markStep` reasoning at `:44-52` that defeats the `SWITCH_FAILED:` race).
`switchToHigh` **dissolves**: its only jobs were the platform sniff (`:93`) and a
fail-closed BLE guard (`:98-101`). Promote `switchToHighViaHotspot` → `switchToWifiDirect`
and `switchToHighViaSta` → `switchToWifiNetwork`, moving the shared `markSwitching` +
guard into each. `SwitchToHighOptions.preferHotspot` (`:22-31`) is deleted — the mode *is*
the choice.

New `switchToOff(device, { updateDevice })`:
- BLE live → `ble.writeSleep(device.id)`; the device answers `GOING_TO_SLEEP` and the
  existing session hook does the rest. Nothing new to observe.
- Wi-Fi live → `postSleep(baseUrl)`.
- Success → `{ connectionMode: 'off', connectionSwitch: undefined }`.
- Failure → `markFailed(..., 'off', 'requesting')`.
- **No `connectionSwitch` marker on the happy path.** Sleeping is one round-trip with no
  progress steps, and the marker's presence is what opens `ConnectionModal`
  (`ConnectionModal.tsx:78-133`) — creating one would flash a progress modal with nothing
  to report. Only the failure path needs it.

**`services/http.ts`.** Add `postSleep(baseUrl?)` beside `postTransport` (`:155`), same
shape, reusing `http-retry.ts`. Contract: 200 `{"status":"sleeping"}` / 500. **The
connection dropping right after a 200 is success**, mirroring how `switchToLow`'s comment
(`:191-198`) treats the expected teardown — a naive `catch` here would report a successful
sleep as a failure.

### 4.3 Decision: no Wi-Fi ⇄ Wi-Fi transition; hide the unreachable option

`feature.md` §2 says the app must never silently substitute one Wi-Fi mode for the other.
Review found a stronger fact: **direct ⇄ network cannot be offered at all.**

Both Wi-Fi entry points are BLE writes — `START_AP` (`transport-switch.ts:136`) and
`SWITCH:wifi` (`:164`). Once either Wi-Fi mode is up, the exclusivity invariant has torn
BLE down, so there is no channel left to request the other. The path between them is
necessarily *through Bluetooth*, and that is a real user journey, not a workaround.

Therefore the picker's option set is **dynamic**, and the unreachable Wi-Fi mode is
**hidden, not disabled**. A disabled control reads as "not yet"; this one is not reachable
from here at all, and hiding it is the honest presentation:

| Current mode | Options offered |
| --- | --- |
| `bluetooth` | Off · Bluetooth · Direct · Network |
| `wifi_direct` | Off · Bluetooth · **Direct** — Network hidden |
| `wifi_network` | Off · Bluetooth · **Network** — Direct hidden |
| `off` | all disabled (`isDeviceReachable` false); reconnect from the devices sheet |

The active Wi-Fi mode stays listed because it is the current selection. **A hint under the
picker must explain the absence** while a Wi-Fi mode is active ("switch to Bluetooth first
to reach the other Wi-Fi option") — an option that silently vanishes reads as a bug.

On web this composes with the platform gate below: `wifi_direct` is hidden regardless of
mode.

### 4.4 UI surface

**`ConnectionModePicker`** (Paper `SegmentedButtons`, as today). Replace the `onChange`
if-ladder (`EnergyModePicker.tsx:45-56`) with a dispatch map keyed by mode. Disabled rules:

- `off` — enabled whenever `isDeviceReachable(device)`.
- `bluetooth` — keeps today's lock when `device.transport === 'wifi'` (no BLE identity),
  with its explanatory hint.
- `wifi_direct` — **hidden** when `!isLocalNetworkJoinSupported()` (`services/network-binding.ts`):
  web, iOS and Android < API 29 cannot join a SoftAP in-app. This is the same predicate
  that drove the old implicit choice, now surfaced honestly.
- all disabled while switching.

Preserve the component's contract (header doc, `:15-31`): render + dispatch only, no
progress or failure UI.

**Layout risk.** Four segments with these labels will crowd a phone. Use short segment
labels (Off · Bluetooth · Direct · Network) with the full wording in the hint below, and
keep the long strings as `accessibilityLabel` so e2e selectors stay readable. Note §4.3
means at most **three** segments ever render at once, which materially reduces this risk.
If it still wraps, fall back to a vertical row list inside an `M3Card` — which matches the
Settings language anyway.

**Knock-on:** `ConnectionModal`'s hotspot-failure dialog ("Retry hotspot" / "Use home
Wi-Fi", `:135-138`) becomes "re-pick a mode", but stays as in-context recovery — rewire to
`switchToWifiDirect` / `switchToWifiNetwork`.

**Rail (`NavRail.tsx`).** Order top→bottom: nav items → `flex:1` spacer → **log feed** →
**notification bell** → `LocaleToggle` → `ThemeToggle` → devices FAB. The bell moves out
of `AppShell`'s absolutely-positioned overlay (`:80-85`, `:103-110`); `AppShell` keeps
owning the open/`markAllRead` state (including the adjust-during-render guard at `:37-43`)
and passes it down exactly as `devicesOpen`/`onDevicesPress` already are. `AppBar`'s
`withBell` 52px reservation (`:13,16,28-30`) is deleted along with its store subscription.

`NotificationBell` gains a `style` prop and adopts `iconButtonStyles.button` (44×44,
`constants/icon-button.ts`) — the same contract `ThemeToggle`/`LocaleToggle` use. At its
current 36×36 with a `surface2` fill it reads undersized and out of place beside them.

**Keep the `hasNotifications` conditional mount.** `device-connectivity.spec.ts:42-53`
uses the bell's appearance as its signal that a notification landed. Making it
always-visible is a separate decision.

**`RailPopover`.** Both panels need identical chrome, and `yarn dup` (jscpd) is a hard gate
(`CONVENTIONS.md:47-59`) — two hand-copied popovers will fail the build. Extract: the
positioned shell (`top: 0, left: 52`, opening to the right of the 84px rail), a
`SectionLabel` header row with an action slot and close button, and an `M3Card` body.
`NotificationCenter`'s width clamp (`:69`) must now subtract the rail width too, and the
comment at `:68` describing the old parent-width assumption is stale.

**Settings visual language** for both panels: `SectionLabel` heading, non-elevated
`M3Card` body (`t.surface1`), rows on the `InfoRow` rhythm (`paddingVertical: 14`,
`paddingHorizontal: 18`, `gap: 14`), **no dividers** — `SettingsScreen.tsx:124-127` stacks
rows in a card with none. Radius 20 to match `M3Card.tsx:31-34`. Keep
`NotificationCenter`'s `kindIcon`/`kindColor`/`formatTime` and the 28px kind dot.

**Log feed.** `LogFeedButton` sits below the bell and mounts **only while streaming is
enabled**. Badge = **lines received since last opened**, cleared on open — same semantics
as the bell above it — displayed as `+999` above the cap. New icon registered in
`constants/icons.ts` (`logs: 'script-text-outline'`); every icon must go through
`mapIcon`.

Enable/disable stays **Settings-only**, which is already true: the Switch lives in
`LogsSection.tsx:33-38`, reachable only from `SettingsScreen.tsx:117-122` and only when
`device.paired`. The other two call sites (`DevicesList.tsx:73`,
`useDeviceBleSession.ts:176`) are teardown-only and never enable. The rail entry is a
**view, never a toggle**.

`LogCenter` renders on `RailPopover` with an **Export** action where notifications have
"Clear all", and a `FlatList` (not `ScrollView` — up to 999 rows) of parsed lines:
level-coloured tag, monospace message, uptime. Keep the existing `logs.bufferTruncated`
hint when capped.

### 4.5 State & UX

**`logs-store.ts`** — zustand, modelled on `notifications-store.ts` but **without**
`persist`; the buffer is in-memory by decision, and persisting it would mean writing the
whole JSON blob to MMKV on every line during an active stream.

```
MAX_LINES = 999      // drop-oldest
state: { lines, unread, streamingDeviceId, capped }
actions: append(lines), markRead(), clear(), setStreaming(deviceId | null)
```

`use-log-streaming.ts` keeps its flush machinery — the 50 ms interval and the 200-line
`PENDING_HIGH_WATER` backpressure drop exist because BLE notifies arrive far faster than
React can render — but writes into the store instead of local state. Its `resetSession`
device-change/unpair logic (`:164-193`) becomes `setStreaming(null)` + `clear()`. This is
what makes the buffer outlive `SettingsScreen` unmounting the section on navigation.

**`log-parse.ts`.** The app currently never parses a line. Real wire format
(`esp32-s3/lib/Logger/Logger.cpp:115-119`):

```
{"name":"esp32","hostname":"esp32-s3","pid":1,"level":30,"tag":"WIFI","msg":"…","time":123456,"v":0}
```

Three things the parser must handle:
- **`time` is `millis()` uptime, not wall-clock.** Present it as uptime; never feed it to
  `new Date()`.
- **A short variant exists** (`Logger.cpp:195-197,231-234,297,306`) missing
  `name`/`hostname`/`pid` and sometimes `v`, emitted by recursion-safe internal paths.
- **Any `JSON.parse` failure keeps the raw string** rather than dropping the line — a
  truncated line (the framing contract is explicitly lossy-but-never-corrupt) still
  carries information.

Levels `10/20/30/40/50/60` (`Logger.h`); colour from theme tokens (`t.error` ≥ 50,
`t.onSurfaceVar` below). No new palette.

**Latency.** Every path here is local: store writes and a `FlatList`. The only network
calls are `postSleep` (one round-trip) and the existing switch flows, which already own
their progress UI. Well inside the 500 ms budget.

**Empty/error states.** Log panel empty → `logs.empty`. Export failure → a new
`logs.exportFailed` string in the panel (not a silent no-op). Notification panel empty
state is unchanged.

### 4.6 Export

New dependencies **`expo-file-system` + `expo-sharing`** (`npx expo install`). This is
contrary to the default in `ui/AGENTS.md:36-38` and is recorded here as the explicit
decision that file requires. There is no zero-dependency native path: `ui/modules/` holds
only `local-network` (a Wi-Fi binder), and the manifest's storage permissions are
`maxSdkVersion="32"`. Both packages are native → the Android app must be **rebuilt**
(`./build.sh ui`), not just reloaded.

Platform split via the repo's `name.tsx` / `name.web.tsx` convention — `ui/` has no
instance of it yet, so this is the first:
- **Native** `export-logs.tsx` — write NDJSON to cache, then `Sharing.shareAsync`.
- **Web** `export-logs.web.tsx` — `Blob` + `createObjectURL` + synthetic `<a download>`;
  touches neither dependency.

Verify both APIs against the installed SDK with **context7** before writing
(`CLAUDE.md` requires it; `expo-file-system` changed its surface in recent majors).

### 4.7 i18n

All three places, every time: the `en` object, the mirrored `TranslationDictionary` type
in the same file, and `fr.ts` (a missing French key is a **compile error** — `fr.ts:3`).

- Rename `settings.energyMode` → `connectionMode`, `energyLow` → `modeBluetooth`,
  `energySwitching*`, `energySwitchFailed`, `energyLowUnavailable` →
  `modeBluetoothUnavailable`; rewrite the hint.
- `energyHigh` splits into `modeWifiDirect` ("Direct connection") and `modeWifiNetwork`
  ("Rejoin network"), each with a short segment label and a sentence of hint copy.
- New: `modeOff` ("No connection") + deep-sleep hint, `modeSwitchingOff`,
  `modeWifiDirectUnavailable`, and the §4.3 "go via Bluetooth" hint.
- `connectSteps.*` (`en.ts:157-178`) is keyed by a `High`/`Low` suffix built in
  `ConnectionSteps.tsx:60-72`; with four modes that scheme breaks — replace with a
  per-mode lookup. The existing `HIGH_HOTSPOT_STEPS` / `HIGH_STA_STEPS` arrays
  (`ConnectionSteps.tsx:15-29`) already encode the direct/network distinction and map
  straight onto the new modes.
- `logs.startStreaming` / `logs.stopStreaming` (`en.ts:80-81`) are **declared but dead** —
  repurpose or delete rather than leave them. New: log panel title, export action, export
  failure, and `nav.openLogs`.

### 4.8 Tests (Jest)

Renamed/updated: `connection-mode-picker.test.tsx` (from `energy-mode-picker.test.tsx` —
all 215 lines are keyed on `settings.energy*` keys), `device-helpers.test.ts:44-82`,
`transport-switch.test.ts`, `connection-modal.test.tsx`,
`useDeviceBleSession.test.ts:543+`, `useSoftApJoin.test.ts`, `wifi-provisioning.test.ts`,
`photos-screen.test.tsx`.

New:
- `stores/__tests__/logs-store.test.ts` — 999-line drop-oldest eviction, `capped` latch,
  unread increments and resets on `markRead`.
- `utils/__tests__/log-parse.test.ts` — full line, short variant, malformed line falls back
  to raw, truncated line, uptime is not treated as a date.
- `services/__tests__/transport-switch.test.ts` — `switchToOff` over BLE vs HTTP; the
  post-200 connection drop counts as success; failure sets the marker.
- `components/__tests__/connection-mode-picker.test.tsx` — the §4.3 hiding rule per mode,
  and `wifi_direct` hidden when `isLocalNetworkJoinSupported()` is false.

There is no existing test for `use-log-streaming.ts`, `LogsSection`, `NotificationCenter`,
`NavRail` or `AppShell`, so the rail work starts from an empty baseline.

### Amendment — feeds become pages, icon-only modes, and two correctness fixes

Added after the original scope shipped, from using it on a phone. §4.4's rail-popover
design and §4.5's mark-read rules are superseded by B1 below.

**B1 — `/logs` and `/notifications` are routes.** `RailPopover`, `LogCenter` and
`NotificationCenter` are deleted; `screens/LogsScreen.tsx` and
`screens/NotificationsScreen.tsx` carry the same row renderers verbatim, behind
`app/logs.tsx` / `app/notifications.tsx` (3-line re-exports, matching `index`/`photos`).
The shared shell is `components/FeedPage.tsx` — `AppBar` + optional action + `M3Card` —
which exists for the same reason `RailPopover` did: `yarn dup` is a hard gate. It is
deliberately **not** a `ScrollView`, unlike `SettingsScreen`: the log page scrolls a
`FlatList`, and a virtualised list nested in a scroll view loses its virtualisation.

Rail entries keep their position, conditional mount and badge, and gain `active` (from
`pathname`) in place of `open`; pressing them `router.replace`s, matching the no-op-when-
active rule the nav items already use. `AppShell` sheds `logsOpen`/`centerOpen` and both
adjust-during-render guards; each page calls `markRead` in a mount-only effect.
**`hasNotifications` stays a conditional mount** — three specs use the bell's appearance
as proof a notification landed.

`expo customize tsconfig.json` regenerates `.expo/types/router.d.ts`; without it
`typedRoutes` rejects the new hrefs.

**B2 — the log session moves above the router** (`contexts/LogStreamingContext.tsx`, mounted
by `AppShell`). This is the trap B1 sprang: `useLogStreaming` tears its session down on
unmount — unsubscribe, STOP opcode, **clear the buffer** — which was right when the panel
floated over a still-mounted `SettingsScreen`, and is catastrophic when the logs are a page.
Walking from Settings to Logs stopped the stream and wiped exactly what the user had
navigated over to read. Caught by the web E2E, not by unit tests. `LogsSection` now consumes
the context; it still owns the switch, and remains the only place streaming can be toggled.

**B3 — Settings shows the switch and nothing else about the logs.** The `logs.collected`
readout and the `bufferTruncated` hint are removed from `LogsSection` (the latter lives on
the page); `logs.collected` is deleted from `en.ts`, its interface and `fr.ts`. There was
never a buffer-size *setting* to remove — `MAX_LINES = 999` is a module constant.

**B4 — the mode picker is icon-only.** `label` is dropped from every segment;
`accessibilityLabel` stays, so every `getByLabel` selector survives. Verified against the
installed react-native-paper 5.15.3 typings: buttons accept `icon: IconSource`,
`checkedColor`, `uncheckedColor`, and `IconSource` accepts a render function receiving
`{size, color}` — which is what makes the composites possible with no new dependency.
`off` → `sleep` (grey), `bluetooth` → `bluetooth` (blue, existing token), and the two Wi-Fi
modes → `components/ConnectionFlowIcon.tsx`, one parameterised component used twice with
the ends swapped (`wifi → photo_camera` for direct, the reverse for network) so jscpd sees
no duplicate. New `arrow_forward` in `constants/icons.ts` and a new green `wifi` token in
`constants/theme.ts` — `TOKENS` had no green. The accent is the same checked or unchecked:
the mode's identity must not read as "selected".

A caption under the picker names the active mode. **It is not decoration**: Paper reports
selection through `accessibilityState.checked`, which react-native-web drops for its
`role="button"` segments — so without it, removing the labels leaves screen-reader users
(and Playwright) with no way to tell which mode is live.

**B5 — a proven BLE link decides the mode.** Reported from the device: after a sleep and a
reconnect, the picker still read *No connection* while the tile painted Bluetooth and pings
flowed. `connectionMode` had exactly one writer of `'bluetooth'` (`softApLostUpdate`),
reachable only from a Wi-Fi-originated transition, and `connectionModeOf` returns a stored
mode before anything else — so a persisted `'off'` won forever, across relaunches. Three
changes:
- `connect-device.ts` — the BLE-pair success patch states `connectionMode: 'bluetooth'`.
  It deliberately does not touch `connectionSwitch`; `switchToBluetooth` owns that marker
  through its bounded reconnect loop.
- `wifi-provisioning.ts` `applyBleV2StatusToken` — `TRANSPORT:ble` claims the mode too, so a
  device that comes back on its own (long-press wake, firmware revert) also corrects it.
  `'idle'` is excluded: it is also the pre-connection state, and would overwrite `'off'` for
  a device that is merely advertising. `applyDeviceTransport` stays purely transport-shaped.
- `switchToBluetooth` — short-circuits when `btState === 'connected'`. The manual recovery
  was broken too: it POSTed to `device.ip`, which is cleared when a device sleeps.

`connectionModeOf` must NOT fall through on `'off'` — a sleeping device has to keep reading
*No connection*.

**B6 — a failed switch returns to the previous connection.** `useSoftApJoin`'s health-verify
failure marked the switch failed and stopped, leaving the device painted as joined to an AP
that would not answer, with `connectionMode` still Bluetooth and no live link anywhere. It
now delegates to the existing `fallBackToBle`, which drops the Wi-Fi paint, surfaces the
failure on the `verifying` row and nudges BLE back up. Outside a switch the behaviour is
unchanged — steady-state Wi-Fi losing reachability has no previous mode to return to.

**B7 — language moves into Settings** (`components/LanguageSection.tsx`, `SegmentedButtons`).
`LocaleToggle` is deleted from the rail: it cycled locales on tap, which never showed which
languages existed. Labels are autonyms and stay untranslated — which is why the i18n E2E can
no longer use the control's own label as proof of a switch, and asserts translated screen
content instead.

**B8 — the log page reads newest-first, grouped by minute** (`utils/log-grouping.ts`,
`utils/datetime.ts`). Oldest-first buried the line that matters at the bottom of a live
999-row window. The wall-clock stamp cannot come from the device — its `time` is uptime
since boot — so `parseLogLine` now stamps `receivedAt` (arrival), which is the only real
date a line has and is never exported (the NDJSON still carries `raw`). `formatDateTime`
is shared with the notification rows so two feeds one rail entry apart cannot print times
in two shapes; it stops at minutes, which is what makes the formatted string usable
directly as the grouping key. Only the first row of each run carries the stamp.
`groupByMinute` lives in a util, not the screen, so it is testable without dragging Paper
into the test env — and it `slice()`s before reversing, because `lines` is the store array.

**B9 — the always-on mode hint is deleted** (`settings.connectionModeHint`, removed from
`en.ts`, its interface and `fr.ts`). Six lines explaining four modes, above a control the
user had already understood, pushing About and Language off the screen. The conditional
hints stay: they explain an option that is *absent*, which is the one thing icons cannot
say, and two of them are asserted verbatim by `connection-mode-availability.spec.ts`.
`nav.switchLanguage` went with `LocaleToggle` in the same pass.

**B10 — the language choice persists** (`LocaleContext`). Found on the phone: picking
English held until the app was backgrounded, then reverted. The provider derived the locale
from the device on every launch, stored nothing, and its foreground listener *assigned* the
device locale outright. Now two-level like `ThemePreferenceContext` — an explicit choice is
written to AsyncStorage and wins; with none on record the app follows the device, and the
listener only records what the device says. Pre-existing, but a rail button that cycled
languages could get away with it and a *setting* cannot.

**B11 — the unread badges stay clear while their page is open.** Mark-read on mount alone
left the rail counting up the very lines visible on screen during a live stream. Both pages
now re-mark on every batch: the badge means "arrived while you were not looking".

**Android flows.** `i18n-locale-switching.yaml` drives the Settings picker and proves the
switch against translated content, since the autonym labels do not change. `app.yaml` and
`device-connectivity.yaml` hard-asserted the device-less empty state and failed on any bench
that had ever added a device; `app.yaml` is now state-conditional like
`connection-mode-toggle.yaml`, and `device-connectivity.yaml` — the add-a-device journey —
**deletes every remembered device first** so it always tests the same route. `clearState` is
not an option there: it wipes the per-app locale pin `tests.sh` sets.

**B12 — the app follows the camera back to Bluetooth.** The device now forgets its network
on every power cycle and always returns advertising, so "remembered as Wi-Fi, unreachable
over HTTP" became the ordinary state after a power cut rather than a fault —
`connectDevice`'s HTTP branch would fail with no way forward but the mode picker (which
POSTs to an `ip` that sleep already cleared). It now runs the MIRROR of the U8 boot probe
that already existed in the other direction: on a failed health check, chase the device onto
BLE and, on a proven pair, apply `softApLostUpdate()` — which already encodes "back on BLE
IS Bluetooth mode". Guarded exactly like U8: a Wi-Fi-added device has no BLE identity, a
switch in flight owns its own outcome, and `skipBootProbe` callers are driving a mode change
this would fight. Covered by a new `utils/__tests__/connect-device.test.ts`.

**B13 — "Rejoin network" is a provisioning run, not a switch.** With no stored credentials
there is nothing to rejoin, and the firmware refuses `SWITCH:wifi` outright, so
`switchToWifiNetwork` stops writing it: it opens the switch and marks `scanning`, and the
scan-and-pick form takes over. This supersedes §4.2's `SWITCH:wifi` entry point for
`wifi_network`.

The pieces were all already there — `MANUAL_STEPS`, `connectSteps.scanning` and
`connectSteps.selecting` existed for exactly this path, and `selecting` had no writer at
all. What changed is that the form was reachable ONLY by letting the automatic route fail
first, which meant the ordinary way to join a network was to watch the app report an error.
Three edits made it primary:
- `ConnectionModal` — a new `pathFor()` derives the route from the TARGET (`wifi_network` is
  always `'manual'`) instead of the stateful `path`, so the form is on screen from the first
  render and the success latch holds the right list.
- `WifiManualForm` — hides itself on the STEP rather than on `state === 'switching'`. A
  household switch is `switching` from its first moment now, so the old guard hid the form
  for the whole flow it exists to drive. It also writes `selecting` when `NETWORKS:` lands.
- The modal grows a **Cancel** while the user is choosing. It is deliberately
  un-dismissable mid-switch (nothing can abort a switch cleanly), but that reasoning does
  not hold before anything has been asked of the device — without it, picking the mode
  trapped the user.

`ENERGY_SWITCH_STA_CONFIRM_*` went with the removed confirm loop.

**B14 — capture is covered per transport, and the dead wire vocabulary is gone from the
test surfaces.** The web suite gains `capture.spec.ts`: the Bluetooth path (the `CAPTURE`
opcode, result as a `PHOTO:<id>` Status token, no preview card by design) and the
Rejoin-network path (`POST /capture` with the id in the body, then the preview `<img>`
fetching `GET /photos/<id>` — served with `page.route()`, because an `<img>` load never
passes through the stub's `window.fetch` patch). SoftAP capture stays hardware territory
(`wifi-ap-photo.yaml`). The provisioning stub drops its `GET_PREF`/`PREF:` arm and the
`provisioning_strategy` status field — the firmware removed the vocabulary
(esp32_spec Amendment 3), and the app never read it (`DeviceStatusSchema` strips unknown
keys; the jest fixtures that still carried the field are cleaned). Jest is now wired as
`yarn test` and runs in CI as `ui:test` — 335+ tests were previously run only by hand. 345 jest tests, `typecheck`, `lint`, `dup`, `knip:files` and prettier all
clean; Playwright 41 passed; Maestro 7/7 on a Pixel 6 Pro. On real hardware: the reconnect
bug is gone (paired at −47 dBm, picker reads Bluetooth), the icon row fits in both
languages, both pages render, the stream survives navigation and keeps arriving, and the
language choice survives a restart.

## 5. Commit Plan

1. `refactor(ui): rename energy mode to connection mode` — mechanical type/field/function/
   i18n rename to `'bluetooth' | 'wifi'`, all tests updated, green before anything else.
2. `feat(ui): split wifi into direct and network modes` — promote the two switch paths,
   drop `preferHotspot`, add `isWifiMode`, re-key `connectSteps`.
3. `feat(ui): hide the unreachable wifi mode` — §4.3 dynamic option set + hint.
4. `feat(ui): add no-connection mode` — `switchToOff`, `postSleep`, picker segment,
   `off` handling across the consumers.
5. `feat(ui): move notification bell into the nav rail` — parts A, incl. `AppBar` cleanup.
6. `feat(ui): restyle notification panel as settings` — extract `RailPopover`, rebuild
   `NotificationCenter` on it.
7. `feat(ui): add in-memory log store and bunyan parser` — store + parser + tests;
   `use-log-streaming` writes through.
8. `feat(ui): add log feed to the nav rail` — `LogFeedButton` + `LogCenter`.
9. `feat(ui): export collected logs` — deps + platform-split export module.
10. `test(e2e): cover every connection-mode transition on web` — §6.

## 6. E2E Test Plan

**Web only.** No phone is available for this feature, so Playwright carries the whole
journey. Maestro flows are updated for the renamed copy so they are not left broken, but
nothing here depends on them.

**What web can and cannot reach.** `isLocalNetworkJoinSupported()` is false in a browser,
so **`wifi_direct` is unreachable on web by construction** — a browser cannot join a
SoftAP. Web therefore covers the full `off ⇄ bluetooth ⇄ wifi_network` triangle plus the
*absence* assertions for direct. That is every transition the web app can perform, and the
direct-mode journeys stay hardware/Maestro territory (documented, not run here).

**Stub extensions** needed in `tests/e2e/web/tests/helpers/provisioning-stub.ts` (the
existing closure already shares one `state.transport` across both wire surfaces — extend
it, do not fork it):
- `state.transport` gains `'wifi_ap'` and a `'sleeping'` terminal value.
- BLE `SLEEP` → emit `GOING_TO_SLEEP`, then mark the link down.
- `POST /sleep` → 200 `{"status":"sleeping"}` and kill the HTTP surface, exactly as
  `POST /bluetooth` already does at `:230-236`.
- `START_AP` must set `state.transport = 'wifi_ap'` (today it emits the tokens at `:121-123`
  but leaves the shared state on `idle`) so `wifi_ap` is expressible even though web
  cannot select it.

### 02_nominal_capture/connection-mode-transitions.spec.ts
- **User Story**: every mode change the web app can perform round-trips correctly.
- **Simulated state**: shared stub in `exclusiveHttp` mode; BLE-added device starts
  `bluetooth`.
- **Cases**:
  - `bluetooth → wifi_network` — `SWITCH:wifi`, STA confirm, single Wi-Fi glyph, IP row.
  - `wifi_network → bluetooth` — `POST /bluetooth` + BLE reconnect, single
    Bluetooth glyph, device-name row.
  - `bluetooth → off` — BLE `SLEEP`; sleeping glyph; a `'sleeping'` notification entry
    appears in the rail panel.
  - `wifi_network → off` — `POST /sleep` answers 200 before the surface dies; sleeping
    glyph; no failure surface.
  - `off → bluetooth` — reconnect from the devices sheet restores the Bluetooth link.
- **Assertions**: after each transition exactly one connection glyph is visible, the
  picker's selection matches, and no failure copy is on screen.

### 02_nominal_capture/connection-mode-availability.spec.ts
- **User Story**: the user is never offered a mode that cannot work from where they are.
- **Assertions**:
  - In `bluetooth`: Off, Bluetooth and Network offered; **Direct absent** (web platform
    gate) with its stated reason.
  - In `wifi_network`: Off, Bluetooth and Network offered; **Direct still absent**; the
    "go via Bluetooth" hint is visible.
  - In `off`: every segment disabled.
  - A device added over Wi-Fi: **Bluetooth disabled** with `modeBluetoothUnavailable`.

### 03_robustness_and_limits/connection-mode-failures.spec.ts
- **User Story**: a failed mode change is never silent and never strands the user.
- **Cases**: `SWITCH_FAILED:wifi` keeps the device on Bluetooth and opens the manual
  Wi-Fi form (the existing `failSwitch` journey, re-worded); `POST /sleep` answering 500
  surfaces the failure and leaves the device on Wi-Fi; Cancel abandons cleanly and the
  picker is usable again.

### 03_robustness_and_limits/log-feed.spec.ts
- **User Story**: streamed logs are counted, readable and exportable.
- **Simulated state**: stub pushes bunyan lines on the Log Stream characteristic,
  including one short-variant line and one malformed line.
- **Assertions**: the rail entry appears only after streaming is enabled in Settings; the
  badge counts unread and clears on open; the malformed line still renders; the buffer
  caps at 999; Export triggers a download on web.

Run with `./tests.sh e2e web` (dockerized, reproduces in CI).

## 7. Examples

| Example | Path | Why it is the reference |
| --- | --- | --- |
| Rail icon button contract | `ui/src/components/ThemeToggle.tsx`, `LocaleToggle.tsx` | `style` prop + `iconButtonStyles.button` + `mapIcon` + `accessibilityLabel` — exactly what `NotificationBell` and `LogFeedButton` must match. |
| Settings section language | `ui/src/screens/SettingsScreen.tsx:124-127` | `SectionLabel` + `M3Card` + `InfoRow`, no dividers — the pattern both panels adopt. |
| Persisted zustand store | `ui/src/stores/notifications-store.ts` | Shape `logs-store` copies, minus `persist`; `selectUnreadCount` is the badge-selector precedent. |
| Byte-level stream reassembly | `ui/src/types/log-line.ts` + `types/__tests__/log-line.test.ts` | Where `log-parse.ts` plugs in, and the test style for line-level edge cases. |
| Switch orchestration | `ui/src/services/transport-switch.ts:91-248` | The two Wi-Fi paths being promoted, and the failure/marker discipline `switchToOff` must respect. |
| Deferred sleep affordance | `features/2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status/feature.md` §5 | Records `ble.writeSleep` as shipped-without-affordance and names this follow-up. |
| Mode model being replaced | `features/2026-08-11-0946-f08b2ddd-exclusive-energy-modes/` | The exclusivity invariant and switch primitives this feature renames but does not change. |
| Stateful web e2e stub | `ui/tests/e2e/web/tests/helpers/provisioning-stub.ts` | One closure backing BLE + HTTP with a shared transport — extend for `SLEEP` / `/sleep` / `wifi_ap`. |
| Existing switch journey | `ui/tests/e2e/web/tests/settings-transport-switch.spec.ts` | The spec being rewritten; its "assert outcomes, not transient progress" note explains why the happy path does not assert step rows. |
| Custom native module | `ui/modules/local-network/` | The precedent had we needed a hand-rolled export module; recorded as the alternative not taken. |

### Amendment B15 — SoftAP join survives slow bring-up; a fallback releases the device before the network

Bench finding (`./tests.sh e2e android wifi-ap`, app-join mode): the Direct-connection journey
failed on every run, and the Wi-Fi link was fragile even when established by hand. Three
compounding app-side causes, all in the `useSoftApJoin` orbit:

1. **The joined-path health budget collapsed to ~10 s.** `onAvailable` fires at L2
   association; while the specifier network finishes DHCP, every `GET /health` rejects
   INSTANTLY (`ConnectException`, retryable, zero timeout consumed) — so the 4-attempt
   budget really spanned only its back-off table, and a slightly slow lease failed the
   verify every time.
2. **The failed verify then stranded the device.** `fallBackToBle` flipped the transport
   (→ cleanup → `releaseLocalNetwork()`) and nudged ONE BLE connect 2 s later — but the
   firmware was still in AP mode with BLE fully torn down (exclusivity invariant), and only
   restores advertising after `SOFTAP_IDLE_TIMEOUT_MS` (160 s) or an explicit
   `POST /transport {"transport":"ble"}` (now `POST /bluetooth`, B16) — which had just become unreachable because the
   binding was released first, violating this file's own teardown-ordering rule. The nudge
   was additionally dead code in production: it was gated on `cancelled`, which the
   fallback's own transport flip sets before the 2 s delay elapses (only test mocks, which
   do not re-render, ever ran it).
3. **Benign backgrounding burned the lifetime re-join budget**, and an `onNetworkLost`
   landing while a join/probe was in flight was silently discarded (no queue, no re-arm) —
   the flap case ended the session with no retry at all.

**Changes** (`ui/src/hooks/useSoftApJoin.ts`, `ui/src/services/http-retry.ts`,
`ui/src/constants/ble.ts`, `ui/modules/local-network/`):

- `withHttpRetries` gains opt-in `attemptFloorMs`: a RETRYABLE failure that lands sooner
  is padded up to the floor before the normal retry delay. Successes, non-retryable
  failures and the terminal attempt are never delayed.
- Joined-path budget: `SOFTAP_JOINED_HEALTH_TIMEOUTS_MS` 4×5 s → 6×5 s, delays
  `[2,3,5]` → `[2,3,5,5,5]` s, new `SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS = 4 000`.
  Worst-case wall clock ≈ 44 s — above any plausible DHCP, below the manual path's ~55 s,
  well inside the AP idle window (whose deadline an associated station defers anyway).
- `fallBackToBle` now sends a best-effort `POST /bluetooth` (3 s,
  no retries — `SOFTAP_FALLBACK_TRANSPORT_POST_TIMEOUT_MS`) over the STILL-BOUND network
  BEFORE the transport flip, for the triggers where the link may still route
  (`health-verify-failed`, `status-poll-exhausted`); `rejoin-exhausted` skips it (the
  network is provably unbound). A landed POST converts the 160 s strand into a ~2 s
  recovery. The BLE nudge became a bounded loop (`ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS`
  × `SOFTAP_BLE_RECONNECT_DELAY_MS`) that deliberately ignores `cancelled` and stops on
  success or a vanished device row.
- Re-join correctness: an `onNetworkLost` during an in-flight join defers exactly one
  re-join (consumed in `runJoin`'s finally); a VERIFIED re-join resets the budget, making
  `SOFTAP_REJOIN_MAX` a bound on consecutive failures, not lifetime flaps.
- A user retry while joined-and-bound re-runs `probeHealth` instead of a full join
  (`joinLocalNetwork` releases the working binding before re-requesting).
- The status poll starts only after `/health` has verified (new `healthVerified` gate) —
  it no longer races the verify on the same fragile just-bound route.
- Dead `onNetworkUnavailable` event removed from the native module + TS types (zero
  consumers); stale comments fixed (`SWITCH:wifi` NVS note, serve-one-request teardown
  model, boot-rejoin header in `connect-device.ts`).

**Tests**: 12 new jest regressions (flap-deferral, budget reset, POST-before-flip ordering
incl. mock call order, POST skipped on exhausted budget, bounded nudge, verify-then-poll
gate, retry-while-joined, attempt-floor timing ×3, budget arithmetic reworked for the
floor). Web e2e is unaffected by design — Direct connection is unreachable in a browser
(see connection-mode-transitions.spec.ts header); the hotspot regressions live in jest and
on the bench (`wifi-ap-reconnect.yaml`, `WIFI_AP_STABILITY=1`).

### Amendment B16 — `postBluetooth()`: the Wi-Fi → Bluetooth switch must stay CORS-simple

**Symptom (web, 2026-08-22).** Tapping **Bluetooth** from Wi-Fi mode on the web app failed with
`Could not switch connection mode` while devtools showed `OPTIONS /transport → 404`. Root
cause on the app side: `postTransport` sent `Content-Type: application/json` + a JSON body, so
Chromium preflighted the request; the firmware answered the preflight 404; `fetch` rejected with
a `TypeError`, which `http-retry.ts` classifies as retryable, so the 4-attempt budget collapsed
instantly (the `attemptFloorMs` doc describes exactly this) and `switchToBluetooth` ended in
`markFailed(…, 'requesting')`. Native never preflights — web-only.

**Change.** `services/http.ts`: `postTransport(target, baseUrl, options)` →
`postBluetooth(baseUrl, options)`, `fetch(\`${baseUrl}/bluetooth\`, { method: 'POST' })` with
**no headers and no body** (a loud comment says why — do not add either). Outcome union
unchanged except `transport` narrows to `'ble'`. Callers: `transport-switch.ts::switchToBluetooth`
and `useSoftApJoin.ts::fallBackToBle` (B15). Unit test pins `init.headers === undefined &&
init.body === undefined`.

**E2E (web).** The in-page `window.fetch` stub can never see a preflight, and neither can
`page.route()` — a fulfilled route is handed to the renderer without the CORS dance (verified:
a JSON POST sails through a 404-`OPTIONS` route). So `provisioning-stub.ts` gains
`httpVia: 'network'` + `staIp`, and `startDeviceHttpServer({ preflight: 'ok' | 'not-found' })`
runs the device surface as a real Node `http` server on the Playwright host; the stub's
`WIFI_READY:` announces `127.0.0.1:<port>`, which the app uses verbatim as the URL host, so the
browser makes a genuinely cross-origin request. `bluetooth-switch-network.spec.ts`:
(1) the full Rejoin network → Bluetooth journey against a device that 404s `OPTIONS` (the
pre-fix firmware) — must succeed with `POST /bluetooth` seen and **zero** `OPTIONS`; verified to
fail if a JSON body is re-added to `postBluetooth`; (2) negative control proving the harness
observes preflights: a JSON POST is blocked by the 404 `OPTIONS` and allowed by a 204 one.
Existing specs keep the default `httpVia: 'fetch'`.

**E2E (android).** New `wifi-ap-to-ble.yaml` (tap Bluetooth from the picker in the same
process, then the shared `wifi-ap-ble-restored.yaml` assertion: no switching/failure copy,
`Bluetooth Connected`, no `Wi-Fi Connected`, no `192.168.4.1`), driven by `tests.sh` as the
default closing leg of `e2e android wifi-ap`. Android `fetch` never preflights, so this covers
the switch itself, not CORS. *(Not run this round — no ESP32 was attached.)*

### Amendment B17 — coexistence window on the Wi-Fi → Bluetooth switch (app side)

Firmware Amendment 7 keeps Wi-Fi up after `POST /bluetooth` until the app's BLE Status subscribe,
and confirms with `LINK_READY` + `TRANSPORT:ble` on the new link before the HTTP surface goes
away. `switchToBluetooth` keeps GATT-connect-as-success (the session's subscribe is the firmware's
trigger, and `TRANSPORT:ble` lands through `applyBleV2StatusToken`); a failed switch now leaves
the device on Wi-Fi with nothing to revert. Two guards against the overlap:

- `applyBleV2StatusToken(token, { bluetoothSwitchInFlight })` ignores `TRANSPORT:wifi_*` while a
  Bluetooth switch the app started is `switching` — a STATUS answered on the new link before the
  firmware finalises describes the transport being LEFT. `useDeviceBleSession` passes the flag
  through a ref read at token time. Unit-pinned in `wifi-provisioning.test.ts`.
- `useSoftApJoin::pollStatusOnce` success path is gated on `!bluetoothSwitchInFlight()` like the
  catch path already was: a `/status` landing mid-window (the AP still answers `wifi_ap`) must
  not re-assert the transport the user is leaving. Unit-pinned in `useSoftApJoin.test.ts`.

**Web E2E.** `provisioning-stub.ts` models the window: `POST /bluetooth` sets
`state.switchPending` (transport unchanged, HTTP keeps answering under `exclusiveHttp`); the
Status characteristic's `startNotifications` with `switchPending` emits `LINK_READY` +
`TRANSPORT:ble` and only then flips `state.transport = 'ble'`. `startDeviceHttpServer` keeps
serving after the POST. `stubState(page)` exposes the device side (`window.__babyStub`);
`connection-mode-transitions.spec.ts` asserts `{transport:'ble', switchPending:false}` after the
switch — the journey completes through the subscribe, not just the POST. Full web suite green.
Android: `wifi-ap-to-ble.yaml` unchanged in steps; header + README describe the new serial path.

### Amendment B18 — web disables the Wi-Fi → Bluetooth switch

Web Bluetooth has no reconnect-by-address (unlike the mobile app's ble-plx), so
once the device is on Wi-Fi and BLE was torn down, the browser cannot re-open
the GATT link the switch needs — it fails after the firmware's 30 s window
every time (bench: never succeeds on web, works on mobile). So on **web only**,
`ConnectionModePicker` disables the Bluetooth segment while the device is on
Wi-Fi (`bluetoothFromWifiUnsupported = onWifi && Platform.OS === 'web'`), with a
new hint `settings.modeBluetoothWebUnavailable` ("Open the mobile app…"); the
`modeWifiSwapHint` ("switch to Bluetooth first") is suppressed there since its
advice is impossible. Native is unchanged — the round-trip still works and is
covered by the Android/bleak e2e. Disabled+hint (not hidden), matching the
existing `bluetoothLocked` treatment, because Bluetooth is a core mode.

**Tests.** Jest `connection-mode-picker.test.tsx`: web disables + no dispatch,
native still dispatches (Platform.OS mocked). Web e2e: `bluetooth-switch-network`
repurposed to a real-server regression guard (selecting Bluetooth from Wi-Fi is
inert and issues **no** `/bluetooth` request); `connection-mode-availability`,
`connection-mode-transitions` and `settings-transport-switch` updated to assert
the disabled state + web hint instead of performing the (now impossible) return
switch. The unused `stubState` stub helper was removed. Full web suite 44 green,
366 jest, lint/typecheck/dup clean.
