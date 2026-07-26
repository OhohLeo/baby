---
id: 2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status
title: BLE keep-alive heartbeat with deep-sleep status notification
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-07-26
---

# Feature: BLE keep-alive heartbeat with deep-sleep status notification

## 1. Summary

The mobile app and the ESP32-S3 maintain a keep-alive heartbeat over the existing
Baby Control BLE GATT service, and the device announces imminent deep sleep to
the app so the UI can move from a "connected" presentation to a "sleeping"
presentation instead of abruptly showing a dropped link.

The app periodically writes the existing `PING` opcode to the Command
characteristic. The device acknowledges via the existing `PONG` Status
notification and, like today, treats any valid command as activity that resets
its inactivity timer. When the device has seen no activity for the inactivity
window, or when the app explicitly requests sleep, the device emits a new
`GOING_TO_SLEEP` Status notification, takes a short flush window so the packet
reaches the air, then enters deep sleep (which severs the BLE link). The app, on
receiving `GOING_TO_SLEEP`, switches the device tile to a sleeping visual (a "Zzz"
icon), records a `'sleeping'` entry in the NotificationCenter, stops its
heartbeat interval, and closes its local BLE connection cleanly. Because the
device only ever drops the link to deep-sleep, the app also treats a *remote*
link drop while connected (disconnect event, or a heartbeat write failing with
a dead-link error) as the same sleeping transition — the fallback for a missed
`GOING_TO_SLEEP`. A user-initiated disconnect stays `DISCONNECTED`.

This feature reuses the existing `Command` and `Status` characteristics; it adds
one command opcode (`SLEEP`) and one Status token (`GOING_TO_SLEEP`).

## 2. Shared Contract (firmware ↔ app)

### Hardware

- Same ESP32-S3 camera device. No new sensors, actuators, or pins are introduced
  by this feature.
- The deep-sleep wake source used to bring the device back out of deep sleep is
  selected and configured in `esp32_spec.md`; no wake-source selection, pin
  numbers, or sleep API names belong in this section.
- Sleep power budget, flush-window length, and any watchdog/serial guardrails
  around the pre-sleep notification are `esp32_spec.md` decisions.

### Transport

- Protocol: BLE GATT (unchanged). The Baby Control service
  (`a1b2c3d4-1234-5678-9abc-def012345678`) and its four characteristics
  (`Command` write `…5679`, `Status` notify `…567a`, `Log Control` write +
  write-without-response `…567b`, `Log Stream` notify `…567c`) are unchanged.
- **No new GATT characteristics, no new UUIDs, no new services, no new
  properties, and no new `format` values are added by this feature.** The
  `/contracts/ble/gatt-profile.yaml` file remains the normative contract; this
  feature only extends two free-form UTF-8 vocabularies carried by the existing
  `Command` and `Status` characteristics.
- Direction:
  - **Heartbeat**: periodic, app→device, written to the `Command`
    characteristic.
  - **Heartbeat ack**: on-event, device→app, notified on the `Status`
    characteristic.
  - **Sleep alert**: on-event, device→app, notified on the `Status`
    characteristic exactly once per sleep transition.
  - **Manual sleep request**: on-event, app→device, written to the `Command`
    characteristic.
- MTU, security, Log Control opcodes, and Log Stream framing comments in
  `/contracts/ble/gatt-profile.yaml` are normative and unchanged by this
  feature.

### Data Schema

All payloads are short UTF-8 strings written to the existing `Command`
(write) characteristic or notified on the existing `Status` (notify)
characteristic, per `/contracts/ble/gatt-profile.yaml`. The app MUST ignore
Status tokens it does not recognise (existing rule, unchanged).

**Command characteristic — app→device well-known opcodes (UTF-8 strings):**
- `PROV` — provision Wi-Fi (unchanged).
- `START_SOFTAP` — start soft-AP mode (unchanged).
- `HOTSPOT` — start hotspot mode (unchanged).
- `TRANSFER_COMPLETE` — request immediate teardown + deep sleep (unchanged).
- `PING` — link-level heartbeat; device resets its inactivity timer and
  replies with `PONG` (unchanged).
- **`SLEEP` (NEW)** — manual sleep request. The device performs the same
  sleep sequence as the inactivity-timeout path: emit `GOING_TO_SLEEP`,
  flush, deep-sleep. It is treated as a valid command (it resets the
  inactivity timer, like every other valid command, before the sleep sequence
  runs).

**Status characteristic — device→app well-known tokens (UTF-8 strings, some
with a single `:`-separated argument):**
- `LINK_READY` — link is up (unchanged).
- `PONG` — heartbeat acknowledgement (unchanged).
- `CONNECTED:<mode>` — connectivity mode entered (unchanged).
- `ERROR_WIFI` — Wi-Fi error (unchanged).
- `IP_READY:<ip>` — IP configured (unchanged).
- `LOG_REFUSED_MTU:<negotiated_mtu>` — log streaming refused on low MTU
  (unchanged, normative).
- **`GOING_TO_SLEEP` (NEW)** — emitted exactly once, immediately before the
  device takes down the BLE radio and enters deep sleep. After this token the
  BLE link will be severed; the app MUST treat reception of this token as the
  authoritative end-of-session signal (replacing what would otherwise look
  like an abrupt disconnect).

No new fields, no struct layouts, no binary encodings, no new descriptors. The
shape of every existing payload is unchanged; only the recognised vocabulary on
the two free-form string characteristics grows by one command opcode and one
Status token.

### Behavior

**Heartbeat lifecycle (app→device, periodic):**
- While the app is connected to the device AND in the foreground, it writes
  `PING` to the Command characteristic on a fixed cadence (target 30 s; the
  exact constant lives in `ui_spec.md`).
- The heartbeat starts when the app reaches the `CONNECTED` state and stops on
  any of: BLE disconnect, app backgrounded, app sleep, receipt of
  `GOING_TO_SLEEP`, or transition to the `SLEEPING` / `DISCONNECTED` state.
- The device acks each `PING` with `PONG` on the Status characteristic
  (existing behavior, no regression).
- The device treats any `PING` — and any other valid command — as activity
  that resets its inactivity timer (existing behavior, no regression).

**Inactivity timeout (device-side, autonomous):**
- The device tracks time-since-last-activity. If no activity is seen for the
  inactivity window (target 120 s; exact constant lives in `esp32_spec.md`),
  the device begins the sleep sequence. Heartbeats and any other valid command
  reset this timer, so a steady heartbeat keeps the device awake.
- A late or missed heartbeat that still lands inside the inactivity window is
  tolerated — the device must NOT deep-sleep prematurely while the app is
  actively heartbeating, even if a single heartbeat is delayed.

**Manual sleep (app→device):**
- The app may write `SLEEP` to request immediate deep sleep (e.g., user-initiated
  "put device to sleep"). The device runs the same sleep sequence as the
  inactivity-timeout path.
- `SLEEP` is a valid command and resets the inactivity timer before the
  sleep sequence runs (so the device records a clean activity edge before
  tearing down — no race between the timer and the teardown).

**Device-side sleep sequence (single, shared by inactivity-timeout and manual
`SLEEP` paths):**
1. Emit `GOING_TO_SLEEP` on the Status characteristic exactly once.
2. Take a short, non-blocking flush window so the notification reaches the air
   before the radio is torn down (length owned by `esp32_spec.md`).
3. Enter deep sleep, which severs the BLE link. The wake source for the next
   wake is selected/configured in `esp32_spec.md`.
- `GOING_TO_SLEEP` MUST be delivered before the BLE radio is taken down so the
  app receives it whenever the device deep-sleeps while connected. If the link
  drops without a preceding `GOING_TO_SLEEP` (the notify was missed — e.g. the
  Web Bluetooth central misses the flush window), the app falls back to
  treating the remote drop as `SLEEPING` — the device's only reason to sever
  the link is deep sleep. Only a user-initiated disconnect transitions to
  `DISCONNECTED`.

**App-side state machine:**
- The device status has three well-defined values:
  - `CONNECTED` — BLE link up, heartbeat running, connected (Bluetooth) icon
    shown.
  - `SLEEPING` — the device went to sleep. Primary trigger: `GOING_TO_SLEEP`
    received. Fallback triggers (missed notify): the BLE disconnect event, or
    a heartbeat write failing with a dead-link error, while `CONNECTED` **and
    after the link has proven itself** (a Status token received, or a `PING`
    write that landed). A drop before that is a failed connection, not sleep,
    and surfaces as `'error'` — see `ui_spec.md` §0.2. The
    connected (Bluetooth) icon is replaced with a "Zzz" icon; heartbeat
    interval stopped; local BLE connection cleanly closed; a `'sleeping'`
    entry ("ESP32 entering Deep Sleep mode", 💤 icon) is recorded in the
    persistent NotificationCenter.
  - `DISCONNECTED` — the user disconnected (or a connect attempt never
    reached `CONNECTED`); existing disconnect handling applies.
- Transitions are unambiguous: `CONNECTED → SLEEPING` on `GOING_TO_SLEEP` or
  on a remote link drop; `CONNECTED → DISCONNECTED` on user-initiated
  disconnect; `SLEEPING` is terminal for this session (the app does not
  auto-reconnect on `SLEEPING`; the next session starts fresh on the next
  user-initiated connect).

**Error-handling requirements:**
- App heartbeat write failures (e.g., transient BLE error) are logged and do
  not crash the app; a single *transient* failed write does not transition the
  state — the interval keeps ticking. Only a *dead-link* write failure (typed
  `BleLinkDeadError`), the BLE disconnect event, or `GOING_TO_SLEEP` are
  transition triggers, and all three transition to `SLEEPING`.
- A late/missed heartbeat that still lands inside the inactivity window is
  tolerated by the device (no premature sleep).
- `GOING_TO_SLEEP` must be emitted before the link tears down; if it is not
  received, the app still treats the remote drop as `SLEEPING` (fallback —
  the device only drops the link to deep-sleep).
- Existing command flow (`PROV`, `START_SOFTAP`, `HOTSPOT`,
  `TRANSFER_COMPLETE`) and existing Status tokens (`LINK_READY`,
  `CONNECTED:<mode>`, `ERROR_WIFI`, `IP_READY:<ip>`, `LOG_REFUSED_MTU:<mtu>`)
  are unchanged in meaning and in handling.

## 3. Verdict
- **ESP32**: Feasible — see `esp32_spec.md`. The feature extends the existing
  `PING`/`PONG` path, the existing inactivity-based deep-sleep idle timeout,
  and the existing `TRANSFER_COMPLETE` teardown path; it adds one pre-sleep
  notification and one manual-sleep command.
- **UI**: Feasible — see `ui_spec.md`. The app already subscribes to the Status
  characteristic and already understands `PONG`; adding a periodic `PING` write
  and a `GOING_TO_SLEEP` token handler with a small status-state machine and an
  icon/notification is a self-contained change.

## 4. Acceptance Criteria
- [ ] While the app is connected and in the foreground, it writes `PING` to the
      Command characteristic on a fixed cadence (target 30 s) and stops writing
      it the moment the connection drops, the app goes to the background, or the
      device signals sleep.
- [ ] The device still acknowledges a `PING` with a `PONG` Status notification
      (no regression of the existing behaviour).
- [ ] The device resets its inactivity timer on any `PING` or other valid
      command (no regression of the existing activity-promotion semantics).
- [ ] When the device sees no activity for the inactivity window (target 120 s)
      it emits `GOING_TO_SLEEP` on the Status characteristic, takes a short
      non-blocking flush window, then enters deep sleep (severing the BLE link).
- [ ] When the app writes the new `SLEEP` command, the device performs the same
      sleep sequence as the inactivity-timeout path.
- [ ] `GOING_TO_SLEEP` is emitted exactly once per sleep transition and before
      the BLE radio is taken down; the app must receive it whenever the device
      deep-sleeps while connected.
- [ ] On receiving `GOING_TO_SLEEP`, the
      app switches the device status to `SLEEPING`, replaces the connected
      (Bluetooth) icon with a sleeping ("Zzz") icon, records a `'sleeping'`
      NotificationCenter entry ("ESP32 entering Deep Sleep mode", 💤 icon),
      stops the heartbeat interval, and cleanly closes its local BLE
      connection.
- [ ] A remote link drop while `CONNECTED` without a preceding
      `GOING_TO_SLEEP` (disconnect event, or a dead-link heartbeat write)
      performs the same `SLEEPING` transition, provided the link had already
      carried traffic; a drop before that transitions to `'error'`, and a
      user-initiated disconnect to `DISCONNECTED`.
- [ ] The app's device status state has three well-defined values
      (`CONNECTED` | `SLEEPING` | `DISCONNECTED`) with unambiguous transitions.
- [ ] Existing command flow (`PROV`, `START_SOFTAP`, `HOTSPOT`,
      `TRANSFER_COMPLETE`) and existing Status tokens (`LINK_READY`,
      `CONNECTED:<mode>`, `ERROR_WIFI`, `IP_READY:<ip>`, `LOG_REFUSED_MTU:<mtu>`)
      are unchanged.
- [ ] Heartbeat write failures are logged and do not crash the app; a
      late/missed heartbeat that still lands inside the inactivity window is
      tolerated by the device (no premature sleep).
- [ ] The wake source used to bring the device back out of deep sleep is not
      regressed by this feature (decisions live in `esp32_spec.md`).
- [ ] `/contracts/ble/gatt-profile.yaml` is updated (new command opcode, new
      Status token) and passes `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- The exact heartbeat cadence (30 s) and inactivity window (120 s) are
  device/app constants and live in the spec files, not here.
- The exact length of the pre-sleep flush window and the wake-source choice are
  `esp32_spec.md` decisions; they are not pinned here. Resolved in
  `esp32_spec.md` §3/§4.3 — EXT1 wake on GPIO 0 (unchanged), flush window 200 ms
  (`cfg::SLEEP_NOTIFY_FLUSH_MS`).
- The "Zzz" icon asset/source — resolved in `ui_spec.md` §1/§4: the existing
  `@expo/vector-icons` `MaterialCommunityIcons` `sleep` glyph is reused (no new
  asset); single `sleep: 'sleep'` entry in `ui/src/constants/icons.ts`.
- Whether the sleep notification is a singleton (subsequent `GOING_TO_SLEEP`
  suppressed if already `SLEEPING`) — resolved in `ui_spec.md` §4
  (`useDeviceBleSession`): yes, singleton — a per-session `handled` guard plus
  the `btState === 'connected'` gate make the handler a no-op on a second
  `GOING_TO_SLEEP`.
- Transient toast mechanism — REVISED (2026-07-26, post-implementation): the
  Snackbar `<ToastHost>` / `useToastStore` originally accepted here was
  implemented, then removed during simplification. The Zzz device icon plus
  the persistent `'sleeping'` `NotificationCenter` entry are the only sleep
  surfaces; no transient toast ships. UI-only decision; no change to
  `/contracts/ble/gatt-profile.yaml`.
- BLE disconnect lifecycle for the heartbeat stop trigger — resolved in
  `ui_spec.md` §2/§4: `@main` accepts the `@ui` proposal. A new
  `ble.subscribeDisconnect(deviceId, onDisconnect): Subscription` helper in
  `ui/src/services/ble.ts` (native → `manager.onDeviceDisconnected`; web → fan
  out the existing `gattserverdisconnected` to per-device callbacks, keeping the
  regression test at `ble.test.ts:264-277` green). The single
  `useDeviceBleSession` hook owns the subscription and every state transition.
  UI-only; no contract change.
- Whether a user-facing "Put device to sleep" control ships in this feature —
  resolved in `ui_spec.md` §4: out of scope for this feature. `BLE_COMMANDS.SLEEP`
  and `ble.writeSleep` are added (and exercised by unit tests) so the opcode is
  tolerated and the constant is not dead code, but no user affordance ships.
  Rationale: permissive wording in §2 ("the app may write `SLEEP`"), placement of
  a destructive terminal-for-session control needs deliberate product/design,
  and the state machine / notification / icon all fire on `GOING_TO_SLEEP` regardless of
  whether it originated from the 120 s timeout or a future manual control. A
  follow-up feature can add the control by calling `ble.writeSleep(deviceId)`.