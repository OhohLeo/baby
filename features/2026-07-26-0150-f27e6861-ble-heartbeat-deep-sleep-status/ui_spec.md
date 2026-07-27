---
id: 2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status
title: BLE keep-alive heartbeat with deep-sleep status notification — UI Review
status: agreed
objection_count: 0
created: 2026-07-26
spec: ui
---

# UI Review

## 0. Revision — post-implementation simplification (2026-07-26)

The implementation below was landed, then simplified. The deltas against the
plan in §4 (kept for negotiation history) are:

- **No transient toast.** The Snackbar `<ToastHost>` + `useToastStore`
  (Objection 1 resolution) were implemented and then removed. The sleep
  surfaces are the Zzz device icon (`ConnectionIcons`) and the persistent
  `'sleeping'` `NotificationCenter` entry only.
- **One hook, not two.** `useHeartbeat` and `useSleepStatus` were merged into
  `ui/src/hooks/useDeviceBleSession.ts`, mounted per bluetooth device by
  `ui/src/components/DeviceBleSession.tsx` under `AppShell` (so sessions stay
  alive for every device, not only the selected tile). The hook owns the 30 s
  PING interval (foreground-gated via `AppState`), one `subscribeStatusTokens`
  subscription, one `subscribeDisconnect` subscription, and a single
  `endSession` transition (state flip + best-effort local teardown) shared by
  all triggers. `subscribeGoingToSleep` was removed: the Status subscription
  now does both jobs — `GOING_TO_SLEEP` ends the session, and any other
  well-known token is evidence the link works (see §0.2).
- **Remote drop → `SLEEPING`, but only on a proven link (fallback).** The
  disconnect event, or a heartbeat write failing with the typed
  `ble.BleLinkDeadError`, performs the same `SLEEPING` transition as
  `GOING_TO_SLEEP` (which Web Bluetooth can miss during the 200 ms flush
  window) — *provided the link demonstrably carried traffic first*: a Status
  token (`LINK_READY`/`PONG`) or a `PING` write that landed. A drop with no
  such evidence is a connection that failed during bring-up, not sleep, and
  surfaces as `'error'` with no NotificationCenter entry (see §0.2).
  `GOING_TO_SLEEP` always means sleeping — the device speaking for itself needs
  no corroboration. A user-initiated disconnect stays `DISCONNECTED` —
  `endSession` is guarded by the effect cleanup and a `btStateRef` check.
- **`writePing` fails closed.** On web it resolves the Command characteristic
  on the *live* link only (never `ensureConnected`-reconnects into a sleeping
  peripheral) and throws `BleLinkDeadError` when the link is gone; the native
  arm maps ble-plx dead-link error codes (201/205) to the same typed error.
- **Tests** live in `ui/src/hooks/__tests__/useDeviceBleSession.test.ts`
  (merger of the two per-hook suites, plus the user-initiated-disconnect race
  case) and `ui/src/services/__tests__/ble.test.ts` (`BleLinkDeadError`
  native + web cases).
- **E2E impact:** the §6 `unplanned_disconnect` spec asserts the `SLEEPING`
  fallback (Zzz icon), not `DISCONNECTED`.

### 0.1 Web disconnect defects fixed (2026-07-26)

The `SLEEPING` fallback made the web transport's disconnect signal
load-bearing, which exposed two ways `gattserverdisconnected` lies:

- **Our own teardown looked like the device leaving.** Chrome fires
  `gattserverdisconnected` for a local `gatt.disconnect()` exactly as it does
  for a peripheral-initiated drop, so the Disconnect button, device removal and
  the post-sleep cleanup all fanned out to `subscribeDisconnect` subscribers.
  `releaseWebGatt` now arms a one-shot `suppressDisconnectFanout` on the entry,
  consumed by the listener; `ensureConnected` clears it on every fresh connect
  so an armed-but-undelivered suppression cannot swallow a genuine later drop.
- **A superseded link's event arrived after the reconnect.** The event is
  dispatched as a task, so one queued for the old link could land after
  `gatt.connect()` resolved — clearing the *live* link's characteristic cache
  and reporting a drop while the device was plainly connected. That is what put
  a freshly paired device straight onto the Zzz tile and made it look like
  reconnect no longer worked. The listener now returns early when
  `isWebGattLive(entry)`.

Both are covered by regression tests in
`ui/src/services/__tests__/ble.test.ts` (`subscribeDisconnect (web)`), whose
fake now fires `gattserverdisconnected` on a local `disconnect()` like the
browser does.

Device removal (`DevicesList.handleRemove`) also tears the link down on every
transport now; it previously called only `forgetWebDevice`, which is a no-op on
native, leaving the GATT link open behind a deleted row.

### 0.2 Why a bare drop is not proof of sleep (2026-07-26)

On-hardware serial captures showed a desktop Chrome central connecting and the
peripheral logging `Central disconnected, reason=0x0205` ~180 ms later, with no
MTU exchange, no CCCD subscribe and no `LINK_READY` in between — twice in a row,
at an identical 181 ms interval. `BLE_HS_ERR_HCI_BASE` is `0x200`, so `0x0205`
is HCI `0x05` **Authentication Failure**: the central's OS Bluetooth stack is
starting link-layer encryption (a stale host-side bond) against a peripheral
that declares no security at all (`gatt-profile.yaml:18-26`), and the link dies
before any GATT traffic. An app-initiated teardown would instead read `0x0213`
(remote user terminated) or `0x0216` (local host).

The device in that scenario is awake and re-advertising, so reporting `SLEEPING`
was wrong — and it is what made a freshly paired device on web show the Zzz tile
and look like it would not reconnect. Hence the "link must have proven itself"
condition in §0. The root cause is host-side (forget the device in the OS
Bluetooth settings; Web Bluetooth needs no OS pairing for an unsecured service);
the UI guard only stops the app from misreporting it.

## 1. Verdict

**Feasible — with two open UI-side objections** (a missing transient-toast
mechanism, and a missing native BLE disconnect-event path), both resolvable
inside `ui/` without a contract change.

The contract in `feature.md` §2 / `contracts/ble/gatt-profile.yaml` reuses the
existing `Command` (write) and `Status` (notify) characteristics and only grows
two free-form UTF-8 vocabularies by one opcode (`SLEEP`) and one token
(`GOING_TO_SLEEP`). No new GATT characteristics, UUIDs, services, properties, or
`format` values — so the on-wire shape `ui/src/services/ble.ts` already
implements (`subscribeStatus` → `monitorCharacteristicForDevice` /
`subscribeNotificationWeb`, `sendCommand` → `writeCharacteristicWithResponse*` /
`writeValueWithResponse`) is unchanged. `writePing` already exists
(`ui/src/services/ble.ts:168-170`) and `subscribeStatusTokens`
(`ui/src/services/ble.ts:172-181`) already forwards `LINK_READY` / `PONG`; adding
`GOING_TO_SLEEP` is a one-line mirror.

Findings that drove the two objections:

- **Device-status state owner already exists.** The three-value machine
  `CONNECTED | SLEEPING | DISCONNECTED` maps directly onto the existing
  `Device.btState: ConnectionState` field
  (`ui/src/types/device.ts:5,15`), owned by `useDevices()`
  (`ui/src/hooks/use-devices.ts`) and surfaced through `DevicesContext`
  (`ui/src/contexts/DevicesContext.ts`, consumed via `useDevicesPanel()`).
  No new store/reducer is needed — `ConnectionState` is extended with a
  `'sleeping'` value and the existing `updateDevice(id, { btState })` path is
  the single mutation surface. `DeviceRow` / `DeviceCard` already render
  `<ConnectionIcons btState={device.btState} />` (`ui/src/components/DeviceRow.tsx:24`,
  `ui/src/components/DeviceCard.tsx:19`), so the "Zzz" swap is localized to
  `ConnectionIcons.tsx`.

- **Foreground/background detection already exists.** `AppState` from
  `react-native` is already used in `ui/src/contexts/LocaleContext.tsx:2,38-50`.
  No `@react-native-community/hooks` dependency is required; the heartbeat hooks
  the same `AppState.addEventListener('change', …)` API. No new dependency.

- **Icon set is available.** `@expo/vector-icons` is installed
  (`ui/package.json:6`) and `MaterialCommunityIcons` is already wired as the
  Paper icon family (`ui/src/app/_layout.tsx:2,11-14`). `MaterialCommunityIcons`
  ships a `sleep` glyph (moon — the closest standard glyph to "Zzz"), so no new
  PNG/SVG asset is needed; a single `sleep: 'sleep'` entry in
  `ui/src/constants/icons.ts` `ICON_MAP` is enough. The existing `mapIcon`
  indirection (`ui/src/constants/icons.ts:36-38`) keeps `ConnectionIcons` on the
  same icon-factory path it already uses (`mapIcon('bluetooth')`).

- **Toast mechanism does NOT exist (Objection 1).** `feature.md` §2 / AC
  requires a *brief toast* ("ESP32 entering Deep Sleep mode", 💤). The app has
  no toast library and no transient toast surface today: the only notification
  UI is the persistent `NotificationCenter` panel
  (`ui/src/components/NotificationCenter.tsx`) fed by a zustand
  `useNotificationsStore` (`ui/src/stores/notifications-store.ts`) whose items
  persist to MMKV and never auto-dismiss. A panel entry is not a "brief toast".
  See §2.

- **Heartbeat "connection dropped" stop-trigger is not exposed on native
  (Objection 2).** Today `ble.ts` exposes only *user-initiated* disconnect
  (`disconnect()` → `cancelDeviceConnection`, `ui/src/services/ble.ts:110-116`;
  `DevicesList.handleDisconnect`, `ui/src/components/DevicesList.tsx:37-64`).
  The only event-based disconnect hook is `gattserverdisconnected`
  (`ui/src/services/ble.ts:390-399`) on the **web** path, and it only clears the
  GATT cache — it does not notify any subscriber. There is **no native
  `onDeviceDisconnected` listener**. So the heartbeat interval has no
  authoritative "the link just dropped" signal to stop on for the native
  transport. See §2.

The `PING` heartbeat itself is well within the ≤500 ms latency budget (a single
short GATT write every 30 s; no fetch, no render on `PONG`), and the existing
`writePing`/`subscribeStatusTokens` shape makes the test surface a straight
extension of `ui/src/services/__tests__/ble.test.ts`.

## 2. Active Objections

> Both prior objections RESOLVED (`@main` accepted both proposals — see
> feature.md §5). Cross-review of `esp32_spec.md` (this round) surfaced **no
> incompatibility** — see §3 "Resolved Objections" + the cross-check notes at
> the end of this section. Frontmatter `status: agreed`, `objection_count: 0`.

- **Field:** UI toast / notification surface
  **Issue:** `feature.md` §2 *Behavior* and AC require a *brief toast*
  ("ESP32 entering Deep Sleep mode", icon 💤) on `GOING_TO_SLEEP`. The app has
  no transient toast mechanism today — only a persistent, MMKV-persisted
  `NotificationCenter` panel (`ui/src/components/NotificationCenter.tsx`,
  `ui/src/stores/notifications-store.ts`) whose items never auto-dismiss. A
  panel entry is not a "brief toast"; rendering one would violate the design
  system's notification semantics (panel = history, toast = transient) and the
  contract's "brief" wording.
  **Proposal:** Introduce a minimal, design-system-native toast surface backed
  by `react-native-paper`'s `Snackbar` (already installed, no new dependency),
  rendered once at the app root. Add a tiny zustand `useToastStore`
  (non-persisted) with `show({ message, icon })`; mount a `<ToastHost>` inside
  `ui/src/app/_layout.tsx` (below `PaperProvider`, above `AppShell`) that maps
  the store to a single `<Snackbar>`. The `GOING_TO_SLEEP` handler calls
  `toast.show({ message: t('sleep.toast'), icon: 'sleep' })`. Additionally push
  a `'sleeping'` entry into the existing `NotificationCenter` for history
  (extend `NotificationKind`, `NotificationCenter.kindIcon`/`kindColor`). The
  Snackbar is the "brief toast"; the panel entry is the audit trail.
  **Location:** `ui/src/app/_layout.tsx`, `ui/src/stores/notifications-store.ts`,
  `ui/src/types/notification.ts`, `ui/src/components/NotificationCenter.tsx`,
  new `ui/src/stores/toast-store.ts`, new `ui/src/components/ToastHost.tsx`.
  **Status:** resolved
  **Resolution:** `@main` accepted the proposal; see feature.md §5 — implemented in
  §4 (files: `ui/src/stores/toast-store.ts`, `ui/src/components/ToastHost.tsx`,
  `ui/src/app/_layout.tsx`, `ui/src/stores/notifications-store.ts`,
  `ui/src/types/notification.ts`, `ui/src/components/NotificationCenter.tsx`).

- **Field:** BLE disconnect lifecycle (heartbeat stop trigger)
  **Issue:** `feature.md` §2 *Heartbeat lifecycle* / AC requires the heartbeat
  to stop "the moment the connection drops" (the `CONNECTED → DISCONNECTED`
  transition). `ui/src/services/ble.ts` does not expose any event-based
  disconnect signal on the **native** path: the only disconnect surfaces today
  are (a) user-initiated `ble.disconnect()` and (b) a web-only
  `gattserverdisconnected` listener (`ble.ts:390-399`) that only clears the GATT
  cache and does not call back any subscriber. The native `react-native-ble-plx`
  `BleManager.onDeviceDisconnected(deviceId, callback)` API is not registered.
  Consequently a heartbeat started on a native device has no authoritative
  "link just dropped" event to clear the interval on — and `feature.md` §2
  explicitly forbids using a single failed `PING` write as the
  `DISCONNECTED` transition trigger. Not raising this would leave the heartbeat
  hammering a dead link on Android/iOS until the user manually disconnects.
  **Proposal:** Add `subscribeDisconnect(deviceId, onDisconnect): Subscription`
  to `ui/src/services/ble.ts`. Native: register
  `manager.onDeviceDisconnected(deviceId, (err, device) => onDisconnect())` and
  return its `Subscription`. Web: extend the existing
  `gattserverdisconnected` listener in `hookDisconnect` (`ble.ts:390-399`) to
  fan out to per-device disconnect callbacks (in addition to clearing the cache,
  preserving the regression tests in `ble.test.ts:264-277`). The
  `useHeartbeat` hook (§4) and the `SLEEPING`/`DISCONNECTED` state transitions
  both subscribe to this; it is the single authoritative disconnect path the
  contract refers to. This is a UI-side implementation gap, not a firmware
  contract violation — raising it so `@main` acknowledges the new
  `subscribeDisconnect` API in `ble.ts` before `implement-feature`.
  **Location:** `ui/src/services/ble.ts` (new `subscribeDisconnect`),
  `ui/src/hooks/useHeartbeat.ts` (consumer).
  **Status:** resolved
  **Resolution:** `@main` accepted the proposal; see feature.md §5 — implemented in
  §4 (files: `ui/src/services/ble.ts` `subscribeDisconnect`,
  `ui/src/hooks/useHeartbeat.ts`, `ui/src/hooks/useSleepStatus.ts`; web path fans
  out the existing `gattserverdisconnected` keeping `ble.test.ts:264-277` green).

## 3. Resolved Objections

- **Field:** UI toast / notification surface — **RESOLVED.** `@main` accepted the
  `react-native-paper` `Snackbar`-backed `<ToastHost>` proposal (feature.md §5).
  Implementation lives in §4: new `ui/src/stores/toast-store.ts` (non-persisted
  zustand), new `ui/src/components/ToastHost.tsx`, mounted in
  `ui/src/app/_layout.tsx`; the `'sleeping'` entry is pushed into the existing
  persistent `NotificationCenter` for history (extends `NotificationKind`,
  `NotificationCenter.kindIcon`/`kindColor`).

- **Field:** BLE disconnect lifecycle (heartbeat stop trigger) — **RESOLVED.**
  `@main` accepted the new `ble.subscribeDisconnect(deviceId, onDisconnect):
  Subscription` helper (feature.md §5). Implementation lives in §4: native
  `manager.onDeviceDisconnected`; web path fans out the existing
  `gattserverdisconnected` listener in `hookDisconnect` (`ble.ts:390-399`) to
  per-device callbacks, keeping the regression test at `ble.test.ts:264-277`
  green. Consumed by `useHeartbeat` and the `SLEEPING`/`DISCONNECTED` state
  transitions in `useSleepStatus`.

### 3.1 Cross-review of `esp32_spec.md` (negotiation round)

Cross-review of the device plan against `feature.md` §2/§4 and
`/contracts/ble/gatt-profile.yaml` surfaced **no UI-side incompatibility**. The
six checks performed:

- **Cadence-window:** 30 s PING vs 120 s inactivity. A single missed tick
  leaves 60 s of inactivity — comfortably below the 120 s
  `cfg::IDLE_TIMEOUT_MS`. **Pass — no objection.**
- **IDLE_TIMEOUT vs heartbeat tolerance:** 120 s / 30 s ⇒ the device tolerates
  up to 4 missed heartbeats before sleeping. `useHeartbeat` ignores `PONG`
  entirely (§4) — a single missing `PONG` is not a state transition. **Pass —
  no objection.**
- **GOING_TO_SLEEP format:** bare UTF-8 token `"GOING_TO_SLEEP"` (no `:` arg)
  on the device side; UI `BLE_PAYLOAD_TOKENS.GOING_TO_SLEEP = 'GOING_TO_SLEEP'`
  (§4). **Match — no objection.**
- **No-subscriber vs subscription-alive-across-background:** `useSleepStatus`
  (§4) subscribes `ble.subscribeGoingToSleep` while `btState === 'connected'`
  and does **not** unsubscribe on background; only the heartbeat *writes*
  pause on `AppState !== 'active'` (per the `useHeartbeat` note in §4). The
  Status subscription therefore stays alive across foreground/background, so a
  `GOING_TO_SLEEP` fired while the app is backgrounded IS delivered on native
  (and the web subscription likewise stays active). The `goToSleep` handler
  runs, flips `btState='sleeping'`, and the toast queues for the next
  foreground. **Pass — no objection.**
- **Teardown-order:** `useSleepStatus` does `stopLogStreaming` then
  `ble.disconnect`, matching `DevicesList.handleDisconnect`
  (`DevicesList.tsx:37-64`). The esp32 §8 risk note already confirms
  `cancelDeviceConnection` on an already-dropped link is benign. **Pass — no
  contract defect.**
- **200 ms flush vs local disconnect:** the device flushes for
  `cfg::SLEEP_NOTIFY_FLUSH_MS = 200` ms BEFORE `NimBLEDevice::deinit(true)`
  severs the link; the app's `useSleepStatus` calls `ble.disconnect` AFTER
  receiving `GOING_TO_SLEEP`, so the notice reaches the air before the device
  severs the link, and the local disconnect is safe. **Pass — no objection.**

## 4. Implementation Plan

> Concrete, file-by-file. Technical details live here, not in `feature.md`.
> Respects: no breaking changes to existing flows, ≤500 ms latency, design
> system, accessibility, foreground transitions.

### Constants — `ui/src/constants/ble.ts`

- Add to `BLE_COMMANDS`:
  ```ts
  SLEEP: 'SLEEP',          // app→device manual sleep request (no args)
  ```
  (Mirrors the no-arg `START_SOFTAP` / `TRANSFER_COMPLETE` shape; `PROV` /
  `HOTSPOT` stay factories.)
- Add to `BLE_PAYLOAD_TOKENS`:
  ```ts
  GOING_TO_SLEEP: 'GOING_TO_SLEEP',
  ```
- New exported cadence constant (lives in `ui_spec.md` per `feature.md` §5):
  ```ts
  /** Heartbeat target cadence (feature.md §2: 30 s). */
  export const BLE_HEARTBEAT_INTERVAL_MS = 30_000;
  ```

### Types — `ui/src/types/device.ts`, `ui/src/types/notification.ts`

- `ConnectionState` (`device.ts:5`) extends to:
  ```ts
  export type ConnectionState =
    | 'connected' | 'connecting' | 'error'
    | 'disconnected' | 'sleeping';
  ```
  `Device.btState: ConnectionState` *is* the `CONNECTED | SLEEPING |
  DISCONNECTED` machine owner — no new store. `'connecting'` / `'error'`
  remain the existing transient pre-connect values; `'sleeping'` is terminal
  for the session. Relaunch resets to `'disconnected'` via the existing
  `useDevices` load path (`use-devices.ts:36-39`).
- `notification.ts`: extend
  `NotificationKind = 'connected' | 'disconnected' | 'connection_failed' | 'sleeping'`.

### BLE service — `ui/src/services/ble.ts`

- `subscribeStatusTokens` (`ble.ts:172-181`): extend the forward set to include
  `BLE_PAYLOAD_TOKENS.GOING_TO_SLEEP` (mirror the existing `LINK_READY` /
  `PONG` branch). Consumers that only care about `LINK_READY`/`PONG` filter
  further; a new `subscribeGoingToSleep(deviceId, onSleep)` helper wraps it for
  the state-machine wiring (parallels `subscribeLogStartRefused`).
- New `writeSleep(deviceId)` (mirrors `writePing`, `ble.ts:168-170`):
  `await sendCommand(deviceId, BLE_COMMANDS.SLEEP)`. (Exercised by tests so the
  constant/helper is not dead code; no UI affordance this feature — see
  `SLEEP` scope decision below.)
- New `subscribeDisconnect(deviceId, onDisconnect): Subscription` (per
  Objection 2). Native:
  `manager.onDeviceDisconnected(deviceId, (err, _dev) => { if (err) console.warn(…); onDisconnect(); })`.
  Web: in `hookDisconnect` (`ble.ts:390-399`), after clearing the cache, fire
  any registered per-device `onDisconnect` callbacks. Keep the existing
  once-only listener behaviour (`ble.test.ts:264-277` must stay green).
- Heartbeat write-failure handling (per `feature.md` §2 *Error-handling*):
  `useHeartbeat` catches `sendCommand` rejections, `console.warn`s them with
  `{ deviceId, err }`, and **does not** transition `btState`. The only state
  transitions are `GOING_TO_SLEEP → 'sleeping'` and the `subscribeDisconnect`
  callback → `'disconnected'`. (A failed write leaves the interval running;
  the next tick or the eventual disconnect/SLEEP token resolves it.)

### Heartbeat hook — new `ui/src/hooks/useHeartbeat.ts`

```ts
export function useHeartbeat(deviceId: string | null, btState: ConnectionState): void
```
- Starts a `setInterval(BLE_HEARTBEAT_INTERVAL_MS)` only when
  `btState === 'connected'` **and** `AppState` is `'active'` (foreground).
  Each tick: `ble.writePing(deviceId).catch(log)`.
- Tears down (clearInterval) on any of:
  - `btState` leaves `'connected'` (`'sleeping'` / `'disconnected'` / `'error'`);
  - `AppState` leaves `'active'` (background/inactive) —
    `AppState.addEventListener('change', …)`, same API as
    `LocaleContext.tsx:38-50`;
  - `subscribeDisconnect(deviceId, …)` fires;
  - `subscribeGoingToSleep(deviceId, …)` fires (handled by the state-machine
    effect below, which sets `btState='sleeping'`, which the heartbeat effect
    reacts to).
- Cleanup returns remove both subscriptions + the interval + the AppState
  listener. Effect deps `[deviceId, btState]`; idempotent re-runs.
- No re-render on `PONG`: the hook ignores `PONG` entirely (the device's
  `PONG` ack is already forwarded by `subscribeStatusTokens` but the heartbeat
  does not gate on it; a missing `PONG` is not a state transition per the
  contract). This keeps `PONG` notifications from re-rendering the device tile.

### Sleep state-machine wiring — new `ui/src/hooks/useSleepStatus.ts`

```ts
export function useSleepStatus(device: Device | null, updateDevice, onToast): void
```
- Subscribes `ble.subscribeGoingToSleep(device.id, onToken)` while
  `device.btState === 'connected'`.
- On `GOING_TO_SLEEP`:
  1. `updateDevice(device.id, { btState: 'sleeping', connected: false, paired: false })`;
  2. `onToast({ message: t('sleep.toast'), icon: 'sleep' })` (drives
     `ToastHost`); also `notificationsStore.push('sleeping', …)` for the panel;
  3. best-effort `ble.stopLogStreaming(device.id)` then `ble.disconnect(device.id)`
     (same teardown order as `DevicesList.handleDisconnect`, `DevicesList.tsx:37-64`).
  Singleton guard: if `btState` is already `'sleeping'` the handler is a no-op
  (answers `feature.md` §5 open question — single toast per session).

### Device-tile icon — `ui/src/components/ConnectionIcons.tsx`

- Extend `ConnectionIcons` to render the "Zzz" glyph when `btState === 'sleeping'`:
  ```tsx
  if (btState === 'sleeping') {
    const sleepLabel = translate('common.sleeping'); // "Sleeping (deep sleep)"
    return (
      <View style={styles.row}>
        <View accessibilityLabel={sleepLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('sleep')} size={size} color={t.onSurfaceVar} />
        </View>
      </View>
    );
  }
  ```
- `accessibilityLabel` for the sleeping state = `t('common.sleeping')`
  (e.g. "Sleeping (deep sleep)"). The existing connected/connecting/error
  labels are unchanged.
- No layout shift: same `size`×`size` slot as the existing connected icon, same
  `styles.row` wrapper.

### Icon map — `ui/src/constants/icons.ts`

- Add `sleep: 'sleep'` to `ICON_MAP` (MaterialCommunityIcons `sleep` glyph —
  moon; closest standard glyph to "Zzz", no new asset).

### Toast surface — new `ui/src/stores/toast-store.ts`, new `ui/src/components/ToastHost.tsx`, `ui/src/app/_layout.tsx`

- `toast-store.ts` (zustand, **non-persisted** — toasts are transient):
  ```ts
  type ToastState = {
    visible: boolean;
    message: string;
    icon: string;
    show: (t: { message: string; icon: string }) => void;
    dismiss: () => void;
  };
  export const useToastStore = create<ToastState>(…);
  ```
- `ToastHost.tsx`: reads `useToastStore`; renders a single
  `<Snackbar visible={…} onDismiss={dismiss} duration={Snackbar.DURATION_SHORT}>
     <View style={{flexDirection:'row', alignItems:'center', gap:8}}>
       <Icon source={mapIcon(icon)} …/>
       <Text>{message}</Text>
     </View>
   </Snackbar>`. Snackbar is the design-system transient toast (Paper is the
   project's primary design system, `ui/AGENTS.md`). `accessibilityLiveRegion="polite"` on the Snackbar so the message is announced.
- Mount `<ToastHost />` inside `RootLayout` in `_layout.tsx` after
  `PaperProvider` (Snackbar needs the Paper context).

### i18n — `ui/src/i18n/translations/en.ts` + `fr.ts`

- `common.sleeping`: en `'Sleeping (deep sleep)'`, fr `'En veille (sommeil profond)'`.
- `sleep.toast`: en `'ESP32 entering Deep Sleep mode'` (verbatim from
  `feature.md` §2; the 💤 is conveyed by the Snackbar's `sleep` icon, not the
  text, to keep the string readable on web/Android). fr `'L'ESP32 entre en
  mode Deep Sleep'`.

### State-machine NOT parallel

- The machine reuses `Device.btState` owned by `useDevices()` /
  `DevicesContext` (`use-devices.ts`, `DevicesContext.ts`). No new zustand store
  for device status. The toast store is the only new store, and it is UI-only
  (not device-status state).

### Lifecycle budget / no breaking changes

- Heartbeat start: a single `setInterval` (microseconds). No fetch, no render.
- `GOING_TO_SLEEP` → state update + Snackbar show + best-effort disconnect:
  one `updateDevice` (existing path) + one Paper Snackbar mount (design
  system). Well under 500 ms. No existing flow changes: `PROV`/`START_SOFTAP`/
  `HOTSPOT`/`TRANSFER_COMPLETE` and `LINK_READY`/`PONG`/`CONNECTED:<mode>`/
  `ERROR_WIFI`/`IP_READY:<ip>`/`LOG_REFUSED_MTU:<mtu>` handling is unchanged.
- The existing user-initiated `DevicesList.handleDisconnect` keeps working; it
  now also implicitly clears the heartbeat via the `btState → 'disconnected'`
  effect in `useHeartbeat`.

### Tests

- Extend `ui/src/services/__tests__/ble.test.ts`:
  - `subscribeStatusTokens` now forwards `GOING_TO_SLEEP` (extend the existing
    "forwards LINK_READY and PONG …" test to also emit `GOING_TO_SLEEP` and
    assert `onToken` is called for it; add `CONNECTED:wifi` stays ignored).
  - New `describe('ble service: writeSleep')`: asserts the 5-byte ASCII `SLEEP`
    is written to `COMMAND_CHARACTERISTIC` (mirror `writePing` test at
    `ble.test.ts:84-98`).
  - New `describe('ble service: subscribeDisconnect')`: native — registers
    `onDeviceDisconnected` and fires the callback; web — `dropLink()` (re-use
    the `makeFakeDevice` helper at `ble.test.ts:174-219`) fires the registered
    `onDisconnect` AND still clears the cache (assert the
    `registers the gattserverdisconnected listener exactly once` test stays
    green at `ble.test.ts:264-277`).
- New `ui/src/hooks/__tests__/useHeartbeat.test.ts`:
  - starts the interval when `btState==='connected'` + `AppState==='active'`;
    advances fake timers (`jest.useFakeTimers()`) by 30 s and asserts exactly
    one `ble.writePing` call.
  - clears the interval when `btState` flips to `'sleeping'` / `'disconnected'`.
  - clears the interval on `AppState==='background'` and restarts on
    `'active'` (no double-interval).
  - a rejected `writePing` is `console.warn`'d and does not flip `btState`.
  - `subscribeDisconnect` firing clears the interval.
- New `ui/src/hooks/__tests__/useSleepStatus.test.ts`:
  - `GOING_TO_SLEEP` → calls `updateDevice` with `btState:'sleeping'`,
    calls `toast.show`, calls `ble.disconnect`.
  - Singleton: a second `GOING_TO_SLEEP` while already `'sleeping'` is a no-op
    (no second toast, no second disconnect).
- `ConnectionIcons` visual: covered indirectly by existing component tests / a
  small RTL test asserting the `sleep` `Icon` renders with the
  `accessibilityLabel` when `btState==='sleeping'`.

### `SLEEP` command — scope decision

**OUT OF SCOPE for this feature's frontend UI.** `BLE_COMMANDS.SLEEP` and
`ble.writeSleep` are added (so the app tolerates the opcode and the constant
isn't dead code, exercised by tests), but **no user-facing "Put device to
sleep" affordance** ships in this feature. Rationale (see §1 + below):

- `feature.md` §2 verbs it permissively ("the app **may** write `SLEEP` …
  e.g., user-initiated") — it is not an acceptance criterion that the app
  *expose* a control; the AC only requires the device to honour a written
  `SLEEP` and the app to react to `GOING_TO_SLEEP`.
- Placement of a destructive, terminal-for-session control needs deliberate
  product/design (where it lives — `DevicesList` trailing actions? a settings
  menu? a long-press on the device row? — plus the disconnect-button's
  existing semantics, and whether to co-locate/suppress it), localization, and
  accessibility review. Bolting it onto `DevicesList` next to the existing
  `link_off` disconnect button risks a UX regression (two near-identical
  teardown actions) within a feature whose stated goal is the heartbeat + the
  sleep *notification*, not a new control.
- The app must — and per this plan does — still tolerate `GOING_TO_SLEEP`
  whether triggered by the 120 s inactivity timeout or by a future manual
  control. The state machine, toast, and icon all fire on the token regardless
  of origin.
- A follow-up feature can add the manual control; when it lands it will call
  `ble.writeSleep(deviceId)` (already in place). Reserving `SLEEP` now keeps
  this feature minimal and non-breaking.

## 5. Commit Plan

> Ordered, atomic, Conventional-Commit subjects (≤50 chars). Each followed by one
> sentence on its contents.

1. `feat(ble): add SLEEP + GOING_TO_SLEEP constants` — add `SLEEP` to `BLE_COMMANDS`, `GOING_TO_SLEEP` to `BLE_PAYLOAD_TOKENS`, and `BLE_HEARTBEAT_INTERVAL_MS` in `ui/src/constants/ble.ts`; extend `ConnectionState`/`NotificationKind` in `ui/src/types/*`.
2. `feat(ble): forward GOING_TO_SLEEP + writeSleep` — extend `subscribeStatusTokens` to forward `GOING_TO_SLEEP`, add `subscribeGoingToSleep` and `writeSleep` in `ui/src/services/ble.ts`.
3. `feat(ble): add subscribeDisconnect hook` — add native `onDeviceDisconnected` + web `gattserverdisconnected` fan-out in `ui/src/services/ble.ts` (resolves Objection 2).
4. `feat(ble): add useHeartbeat hook` — new `ui/src/hooks/useHeartbeat.ts` wiring `setInterval(30s)` `PING` writes to `AppState` + `btState` + disconnect; add `ui/src/hooks/__tests__/useHeartbeat.test.ts`.
5. `feat(ui): add Snackbar toast host` — new `ui/src/stores/toast-store.ts`, `ui/src/components/ToastHost.tsx`, mount in `ui/src/app/_layout.tsx`; add `sleep` icon + `sleep.toast`/`common.sleeping` i18n (resolves Objection 1).
6. `feat(ui): handle GOING_TO_SLEEP state + Zzz` — new `ui/src/hooks/useSleepStatus.ts`; extend `ConnectionIcons.tsx` to render the `sleep` glyph on `btState==='sleeping'`; extend `NotificationCenter` with the `'sleeping'` kind; add `useSleepStatus.test.ts`.
7. `test(ble): cover GOING_TO_SLEEP + SLEEP + disconnect` — extend `ui/src/services/__tests__/ble.test.ts` with the new token/command/disconnect cases.

## 6. E2E Test Plan

> Drives the **real Expo UI** against a **simulated device**: Prism mocks the
> HTTP side from `/contracts/http/openapi.yaml`; the BLE mock (Bumble for
> Android/native, Web Bluetooth mock for the web Playwright suite) serves the
> Baby Control service from `/contracts/ble/gatt-profile.yaml`. Owned by
> `@e2e-web` (Playwright, `ui/tests/e2e/web/`) and `@e2e-android` (Maestro,
> `ui/tests/e2e/android/`). The UI agent **plans** these; it does not author
> them. Run with `ui/tests/e2e` (per `e2e-feature` skill) post-implementation.

### 01_system_ready — heartbeat lifecycle

**Web** — `ui/tests/e2e/web/01_system_ready/heartbeat_foreground.spec.ts`
- **User Story**: While the app is connected to the device and in the foreground, it writes `PING` to the Command characteristic every 30 s, and stops writing the moment the page is backgrounded.
- **Simulated state**: Bumble/Web Bluetooth mock records writes to the Command characteristic; Prism `GET /health` → ok. App `AppState` stubbed to `'active'`, then `'background'`.
- **Assertions**: after 30 s of foreground, exactly one `PING` write was recorded; after a `visibilitychange`/`AppState` background event, no further `PING` writes for 60 s; the device tile still shows the connected (bluetooth) icon.

**Android** — `ui/tests/e2e/android/01_system_ready/heartbeat_foreground.yaml`
- **User Story**: Heartbeat ticks while connected+foreground; pauses on background.
- **Simulated state**: Maestro drives the app to the connected device tile; the BLE mock records `PING` writes; Maestro sends the app to the background and back.
- **Assertions**: serial-log / mock-side: `PING` cadence appears while foregrounded, stops while backgrounded, resumes on return. (`@e2e-android` owns the flow file.)

### 02_nominal_capture — deep-sleep notification

**Web** — `ui/tests/e2e/web/02_nominal_capture/going_to_sleep.spec.ts`
- **User Story**: On `GOING_TO_SLEEP`, the connected Bluetooth icon is replaced with a "Zzz" icon, a `'sleeping'` NotificationCenter entry ("ESP32 entering Deep Sleep mode") is recorded, the heartbeat stops, and the local BLE connection is cleanly closed.
- **Simulated state**: while connected, the BLE mock notifies `GOING_TO_SLEEP` on the Status characteristic exactly once.
- **Assertions**: the device tile shows the `sleep`/Zzz icon with `accessibilityLabel` containing "Sleeping"; the mock records no further `PING` writes; the mock records a GATT disconnect (clean close); a `'sleeping'` entry ("ESP32 entering Deep Sleep mode", 💤/sleep icon) appears in the NotificationCenter history (no transient toast ships — §0).

**Android** — `ui/tests/e2e/android/02_nominal_capture/going_to_sleep.yaml`
- **User Story**: same as web, via Maestro.
- **Simulated state**: BLE mock notifies `GOING_TO_SLEEP`; Maestro inspects the device row.
- **Assertions**: Zzz icon visible; `'sleeping'` NotificationCenter entry present; no `PING` after the token; clean disconnect recorded. (`@e2e-android` owns the flow file.)

### 03_robustness_and_limits — unplanned disconnect + heartbeat write failure

**Web** — `ui/tests/e2e/web/03_robustness_and_limits/unplanned_disconnect.spec.ts`
- **User Story**: If the BLE link drops **without** a preceding `GOING_TO_SLEEP` (missed notify), the app treats the remote drop as the sleep fallback (§0): it transitions to `SLEEPING`, shows the Zzz icon, and stops the heartbeat. Only a user-initiated disconnect produces `DISCONNECTED`.
- **Simulated state**: while connected, the mock drops the GATT link (fires `gattserverdisconnected`) without sending `GOING_TO_SLEEP`.
- **Assertions**: device tile shows the Zzz icon (`accessibilityLabel` containing "Sleeping"); a `'sleeping'` NotificationCenter entry is raised; no `PING` writes after the drop; the app does not reconnect on its own.

**Web** — `ui/tests/e2e/web/03_robustness_and_limits/heartbeat_write_failure.spec.ts`
- **User Story**: A single *transient* failed `PING` write is logged and does NOT transition the device state; the authoritative transitions are the BLE disconnect event, a dead-link (`BleLinkDeadError`) write failure, or `GOING_TO_SLEEP` — all → `SLEEPING` (§0).
- **Simulated state**: the mock rejects one Command write (transient BLE error) while remaining connected.
- **Assertions**: the device tile stays connected (bluetooth icon still shown); the next 30 s tick retries; no state transition until a dead-link signal or `GOING_TO_SLEEP`.

**Android** — `ui/tests/e2e/android/03_robustness_and_limits/unplanned_disconnect.yaml` + `heartbeat_write_failure.yaml`
- **User Story / Assertions**: mirror the web specs above via Maestro + the BLE mock.

### Manual `SLEEP` trigger

**Out of scope** for this feature's UI (no user affordance — see §1/§4). No E2E
test asserts a manual `SLEEP` button, because none ships. A negative test
(optional, `@e2e-web`): assert that no `SLEEP` opcode is written by the app
during a normal connect → idle → `GOING_TO_SLEEP` flow (the device-side
inactivity path drives the sleep; the app only reacts).

### Mock requirement

The BLE mock (Bumble for Android/native, in-page Web Bluetooth mock for the
Playwright web suite) must:
- serve the Baby Control service + `Command` (write) / `Status` (notify)
  characteristics per `/contracts/ble/gatt-profile.yaml`;
- accept and record `PING` / `SLEEP` writes to `Command`;
- on demand, notify `GOING_TO_SLEEP` on `Status` exactly once, then drop the
  link (severing GATT) after a short flush (mirrors the device sleep sequence);
- support an "unplanned drop" mode that severs the link **without** sending
  `GOING_TO_SLEEP`;
- support a "reject next write" mode for the heartbeat-write-failure spec.
Prism (`/contracts/http/openapi.yaml`) serves `GET /health` → ok throughout (the
HTTP side is unchanged by this feature).

## 7. Examples

> Relevant existing UI screens/components per the AGENTS.md "Examples" rule.
> These are study material for the implementer, not imports.

- `ui/src/components/ConnectionIcons.tsx` — the existing Bluetooth icon tile
  (connecting blink / connected solid / error / disconnected-empty-slot). This
  is the single component to extend with the `'sleeping'` → `sleep` glyph
  branch; note the existing `accessibilityLabel` pattern and the
  `useThemeTokens()` colour usage.
- `ui/src/components/DevicesList.tsx` — the existing teardown order
  (`paired:false` → `stopLogStreaming` → `disconnect` → notify
  `disconnected`) at lines 37–64. The `GOING_TO_SLEEP` handler reuses this same
  teardown order, swapping the `disconnected` notification for the
  `sleeping` toast.
- `ui/src/utils/connect-device.ts` — `connectDevice` /
  `connectDeviceWithSnackbar` show the `updateDevice({ btState })` mutation
  pattern and the existing notification surface; the `connecting → connected |
  error` flow is the template for the `connected → sleeping` transition.
- `ui/src/services/ble.ts` — `writePing` (168-170), `subscribeStatusTokens`
  (172-181), `subscribeLogStartRefused` (192-202), `hookDisconnect`
  (390-399). The new `writeSleep` / `subscribeGoingToSleep` /
  `subscribeDisconnect` mirror these.
- `ui/src/contexts/LocaleContext.tsx` (lines 38-50) — the existing
  `AppState.addEventListener('change', …)` usage; the heartbeat hooks the same
  API for foreground/background transitions.
- `ui/src/stores/notifications-store.ts` + `ui/src/components/NotificationCenter.tsx`
  — the existing persistent notification panel + zustand store pattern.
  `NotificationCenter` gains a `'sleeping'` kind for history (the transient
  toast originally planned here was removed — §0).
- `ui/src/components/AppShell.tsx` — mounts one `<DeviceBleSession>` per
  bluetooth device (heartbeat + sleep listeners stay alive for every device,
  not only the selected tile).
- `ui/src/services/__tests__/ble.test.ts` — the `emit` test helper (101-107)
  and the `makeFakeDevice` web helper (174-219) are reused for the
  `GOING_TO_SLEEP`, `writeSleep`, and `subscribeDisconnect` test cases.