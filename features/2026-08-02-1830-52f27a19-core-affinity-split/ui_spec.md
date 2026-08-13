---
spec: ui
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# UI Review — Switchable BLE/Wi-Fi transport with command parity

## 1. Verdict

Overall the contract is **frontend-feasible** (O1 resolved R1 — see §3; R3
re-confirmed below — see §1.4). The refactor surface is real and concentrated,
not risky. Findings per requirement:

### 1.1 Command parity → transport-agnostic command layer — FEASIBLE (refactor)

There is **no command abstraction today**. The app hard-codes the transport per
action:
- `ui/src/services/ble.ts` exports per-opcode writers: `scanWifi`,
  `connectWifi`, `startAccessPoint`, `writeSleep`, `capturePhoto`,
  `queryStatus`, `getPref`, `setPref`, `writePing`, `startLogStreaming`, …
- `ui/src/services/http.ts` exposes only `fetchStatus`, `putPrefs`,
  `fetchHealth`, `uploadFile` — **none** of the Wi-Fi-provisioning / sleep /
  capture control endpoints that feature.md §2.1 adds (`POST /wifi/scan`,
  `/wifi/connect`, `/wifi/ap`, `/wifi/hotspot`, `/sleep`, `/capture`,
  `/transport`, `GET /prefs`, `GET /logs`).
- `ui/src/components/WifiSetup.tsx` calls `ble.scanWifi` / `ble.connectWifi` /
  `ble.startAccessPoint` directly; `useDeviceBleSession` writes
  `ble.queryStatus` / `ble.getPref`; photos go through `ble.capturePhoto`.

So the refactor surface is: a new transport-agnostic command module
(`ui/src/services/commands.ts`) that dispatches over **`activeTransportOf(device)`**
(derived from `device.currentTransport`: `'ble'` → BLE, `'wifi_sta'|`
`'wifi_ap'|'wifi_hotspot'` → HTTP, `'idle'` → keep prior/last-known), returns a
**normalized result shape** (same fields regardless of radio), and is the single
call site for `WifiSetup`, capture, sleep, prefs, and the new switch action.
`ble.ts` keeps its per-opcode writers; `http.ts` gains the control endpoints
with Zod schemas mirroring `openapi.yaml` (`WifiScanResult`,
`WifiConnectRequest`/`Result`, `SleepResult`, `CaptureResult`,
`TransportSwitchRequest`/`Result`, `LogsPage`, `LogStreamEvent`, `DevicePrefs`).
This is additive and non-breaking for existing flows (BLE paths stay; HTTP paths
are new branches chosen only when Wi-Fi is the active transport).

### 1.2 Switchable active transport → single icon + blink — FEASIBLE with the existing design system

- **R2 confirmation — expected BLE disconnect on a successful `ble→wifi`.** R2
  makes the inactive-radio teardown explicit: on `ble→wifi` the BLE stack is
  fully torn down **after** `TRANSPORT:wifi_*`, so the BLE central is
  **disconnected** by the device. The app MUST treat that disconnect as the
  **expected** end of the BLE session (analogous to `GOING_TO_SLEEP`) — NOT as
  a dropped-connection error — and flip the command layer from BLE to HTTP at
  that point. The symmetric `wifi→ble` case already expects the HTTP connection
  to go away (`POST /transport` 200 then close without a 503); the command
  layer switches to BLE on `LINK_READY`+`TRANSPORT:ble`. The exact flag/handler
  (`expectingBleTeardown`) is specced in §4.2/§4.4, and asserted in §6 (no
  error toast/banner on the post-switch BLE disconnect).
- `ui/src/components/ConnectionIcons.tsx` today renders **both** a Bluetooth
  glyph **and** a Wi-Fi glyph side-by-side (driven by `btState` + `wifiState`).
  This directly violates feature.md §1 ("exactly one transport icon at a time")
  and must be rewritten to render **one** glyph from `device.currentTransport`
  (`wifi_*` → Wi-Fi icon, `ble` → Bluetooth icon), with blink during a switch.
- Blink already uses React Native's built-in `Animated` (1 Hz, 500 ms half-period
  — `BLINK_HALF_MS`). `react-native-reanimated` is **deliberately removed**
  (`ui/AGENTS.md`), so the existing `Animated`-based approach is the correct
  one and needs no new dependency. The 1 flash/sec rate is well under the
  WCAG / seizure-safety 3 flashes/sec threshold.
- `DeviceTransport` (`ui/src/types/device.ts`), the Zod `DeviceTransportSchema`
  (`ui/src/services/http.ts`), and `applyDeviceTransport`
  (`ui/src/utils/device-transport.ts`) are **missing `'ble'`** — they enumerate
  only `wifi_sta | wifi_ap | wifi_hotspot | idle`. The contract now emits
  `ble` (`contracts/http/openapi.yaml` `DeviceStatus.current_transport` and
  `contracts/ble/gatt-profile.yaml` `TRANSPORT:<kind>`). Extending the union,
  schema, and mapper is implementation work (the contract is correct), not an
  objection.
- `BLE_COMMANDS` and `BLE_PAYLOAD_TOKENS` (`ui/src/constants/ble.ts`) are
  missing `SWITCH` / `SWITCHING` / `SWITCH_FAILED`; `subscribeStatusTokens`
  (`ble.ts`) and `applyBleV2StatusToken` (`wifi-provisioning.ts`) don't forward
  them yet. Additive.
- Resolving the blink to solid anchors cleanly on the existing tokens already
  parsed by the session hook: `SWITCHING:<kind>` starts blink of the *target*
  glyph, `TRANSPORT:<new_kind>` / `WIFI_READY:<ip>` / `LINK_READY` resolve to
  solid, `SWITCH_FAILED:<kind>` reverts to the prior solid icon (no stuck
  blink). Over HTTP, `POST /transport` 200 `TransportSwitchResult.state`
  (`"switching"` / `"active"`) and 503 `Error` map to the same states; a
  **409** `Error` (re-entrant switch) is a no-state-change signal the UI
  already prevents by disabling the control mid-blink (§4.4), and a stray 409
  just re-enables the control + a brief snackbar (Paper-expressible).

### 1.3 Core-0 co-location has NO frontend impact

Feature.md §2.6 is explicit that task pinning / priorities / watchdog are
device-side, not wire contract. The UI consumes only the **observable**
consequence (`TRANSPORT:<kind>` while both radios coexist during the overlap
window). There is **nothing** for the UI to implement, render, or test for
Core-0 co-location — it is purely `esp32_spec.md` scope. Stated here so it is
not double-counted elsewhere.

### 1.4 R3 — Over Wi-Fi the app polls the EXISTING `GET /status` and diffs consecutive polls — FEASIBLE (additive)

R3 (feature.md §6 R3 item 1, §2.4.2) is the **revised** async-over-HTTP design.
The earlier `GET /events` endpoint + `StatusEvent`/`EventsPage` + a unified
`{token, arg?}` handler fed from `/events` is **REMOVED** — that surface is
NOT in `/contracts/http/openapi.yaml` and is NOT implemented. Instead, over
Wi-Fi the app polls the **existing** `GET /status` (operationId `getDeviceStatus`,
returns `DeviceStatus` with `mode`, `current_transport`, `ip`, `ssid`, `rssi`,
`storage_free`, `provisioning_strategy`) at a UI-chosen cadence and **diffs
consecutive `DeviceStatus` snapshots** to detect the durable state changes
that over BLE arrive as Status tokens, then feeds the SAME
notification-handling code path the BLE Status subscription uses. No new
endpoint, no new schema, no device-side ring buffer, no `EventSource`, no
streaming — just plain `fetch` of an endpoint that already exists. The parity
is achieved by client-side diffing, not by a second pull arm.

- **RN-native safe (R1 guarantee preserved).** `GET /status` is pulled via
  plain `fetch` exactly like `GET /logs` (R1) — no `EventSource`, no streaming
  `Response.body`, no new dependency. Stated normatively in §4.5c.
- **Diff fed into the SAME handlers (the R3 payoff).** The app keeps ONE
  notification-handling code path for Status tokens. BLE Status notify is
  parsed into the internal `StatusToken {token, arg?}` shape and dispatched to
  the shared `handleStatusToken` (§4.5d); over Wi-Fi the new
  `services/status-diff.ts` module takes `(prev: DeviceStatus, next:
  DeviceStatus) => StatusToken[]` and emits the equivalent `StatusToken`
  sequence — which the SAME `handleStatusToken` consumes. The blink state
  machine (§4.4), `CONNECTED:`/`WIFI_READY:`/`TRANSPORT:` resolution, the
  `expectingBleTeardown` set, and the `GOING_TO_SLEEP` end-of-session path are
  written ONCE and are agnostic to whether the input came from a BLE notify or
  a `/status` diff. Mapping (normative, see §4.5b for the full table):
  - `current_transport` changed (e.g. `ble → wifi_sta`) ⇒ emit
    `TRANSPORT:<new_kind>` → drives the blink state machine, the
    `expectingBleTeardown` consume on `ble→wifi_*`, and the
    `activeTransportOf` flip.
  - `mode` set to `STA`/`AP`/`HOTSPOT` with a non-empty `ip` appearing ⇒ emit
    `CONNECTED:<mode>` then `WIFI_READY:<ip>`.
  - `mode → IDLE` / `ip` gone ⇒ emit `WIFI_FAILED`.
  - a `GET /status` poll **failure** (timeout / connection refused) ⇒ emit
    `GOING_TO_SLEEP` (the durable effect of "device unreachable" — the device
    has torn the HTTP server down for deep sleep, or for a `wifi→ble` switch).
    On the `ble→wifi` path the symmetric expected-teardown signal is the BLE
    central disconnect, consumed by `expectingBleTeardown` (R2, unchanged); once
    on Wi-Fi, a `/status` poll failure IS the symmetric expected-teardown
    signal for the `wifi→ble` direction (and for an unsolicited device sleep).
- **One-shot, non-stateful tokens stay BLE-only (feature.md §2.4.2 scope).**
  `PONG`, `LINK_READY`, `LOG_REFUSED_MTU:<mtu>`, a **short-button-press**
  `PHOTO:<id>`/`PHOTO_FAILED` (no subscribed central), and `GOING_TO_SLEEP` as
  a discrete event have NO durable representation in `DeviceStatus` and are
  NOT synthesised by `status-diff.ts` over Wi-Fi. Over Wi-Fi the app observes
  their durable consequence via `/status` diffs OR via the synchronous
  response of the HTTP command that produced them:
  - `PING` ⇄ `GET /health` 200 `{status:ok}` (no `PONG` token over Wi-Fi).
  - `CAPTURE` ⇄ `POST /capture` 200 `CaptureResult {id}` ⇄ `PHOTO:<id>` —
    the Photos screen consumes the capture result **from the HTTP response
    body**, not from a `PHOTO:` token; the Photos notification branch of the
    shared handler is therefore only exercised over BLE (a short-button-press
    `PHOTO:<id>` with no central subscribed).
  - `SLEEP` ⇄ `POST /sleep` 200 `SleepResult` ⇄ `GOING_TO_SLEEP` — the
    solicited sleep end-of-session is driven by the command response; an
    unsolicited `GOING_TO_SLEEP` does NOT arrive over `/status` diffs (its
    durable effect is "device unreachable", which the `/status` poll failure
    itself signals).
  - `LINK_READY` is BLE-only by definition (a BLE central just connected to
    Baby Control); over Wi-Fi the `wifi→ble` transition is observed by the
    `current_transport: wifi_* → ble` diff alone.
  Broadening Wi-Fi-side capture notification (a short-button-press while no
  central is subscribed) is tracked as follow-up (feature.md §7), NOT in scope
  for this feature.
- **Idempotency / no-double-counting.** A token that IS the synchronous
  response of an HTTP command is NOT re-synthesised by `status-diff.ts` for
  that request — the diff only emits the durable state change (e.g. the
  `current_transport` flip after a `POST /transport` switch, the `mode`/`ip`
  after a `POST /wifi/connect`); the command layer applies the command
  result **once** via the response body (existing §4.2 normalizers). The
  shared `PHOTO:<id>` handler stays idempotent regardless — it de-dups on the
  photo id (a small LRU of the last N=16 announced ids) so a short-button-press
  duplicate over BLE does not double-count in the Photos screen / Notification
  Center. Confirmed in §4.5d.

## 2. Active Objections

> **None.** O1 (RN-native SSE infeasibility / new-dep forbidden) was the only
> open objection and is resolved R1 (see §3). The contract now uses polled
> `GET /logs` returning a `LogsPage` of `LogStreamEvent` via plain `fetch` — no
> `EventSource`, no streaming `Response.body`, no new dependency — which fully
> removes the infeasibility. The remaining R1-introduced surface (409 switch-
  in-progress, `LogsPage.truncated` paging) is expressible with the existing
  design system (Paper snackbar / cursor fetch) and handled in §4, not
  blocking.
>
> **R3 re-confirmation:** the revised async-over-HTTP design polls the
> existing `GET /status` (no new endpoint, no `StatusEvent`/`EventsPage`/
> `http-event-poll.ts` — that earlier design is REMOVED) and diffs
> consecutive `DeviceStatus` snapshots via a pure `services/status-diff.ts`
> `(prev, next) => StatusToken[]` that feeds the SAME `handleStatusToken` the
> BLE path uses. This is **pure client-side** — no new contract surface, no
> new dependency, no new design-system component. One-shot non-stateful tokens
> (`PONG`, `LINK_READY`, `LOG_REFUSED_MTU:<mtu>`, a short-button-press
> `PHOTO:<id>`/`PHOTO_FAILED`, `GOING_TO_SLEEP` as a discrete event) stay
> BLE-only. R3 raises NO UI objection.

### Concerns evaluated and resolved in-spec (NOT objections)

- **R2 — Inactive radio fully torn down / active-transport-only dispatch
  (feature.md §2.5).** The contract rule the app must follow: **issue a switch
  over the currently-active transport; after `TRANSPORT:<new>` arrives (and, on
  `ble→wifi`, after the expected BLE disconnect), issue subsequent commands over
  the newly active transport.** Equivalently: while BLE is active the HTTP
  endpoints are unreachable (the HTTP command arm is a no-op/disabled), and vice
  versa. The §4.2 command layer encodes this rule via `activeTransportOf(device)`
  as the single dispatch authority — a switch is itself dispatched via the
  active transport, and `activeTransportOf` is re-derived on every
  `TRANSPORT:<new>` token (and on the consumed `expectingBleTeardown` disconnect
  for `ble→wifi`), so post-switch commands naturally route over the new
  transport. The command layer does **not** even attempt the inactive transport
  (no fallback / no dual-dispatch). No UI objection — the contract answer is
  present and is a pure client-side dispatch rule.
- **R2 — Switch rejected during in-flight capture/upload (Lock/Busy — feature.md
  §2.3.1 "Reject during in-flight work", §6 R2 item 2).** A `SWITCH:` /
  `POST /transport` arriving while a capture OR an upload is in flight is
  REJECTED: BLE `SWITCH_FAILED:<kind>` / HTTP **409** with a distinguishable
  `error` string (`"CAPTURE_IN_PROGRESS"` / `"UPLOAD_IN_PROGRESS"`). The
  in-flight op is NOT aborted, the active transport is unchanged, and **no
  `SWITCHING:` is emitted**. UI handling (mirrors the existing 409 "switch in
  progress" affordance, see §4.4/§4.6): a distinct Paper snackbar
  (`Capture in progress — retry switch` / `Upload in progress — retry switch`),
  the icon stays **solid** on the current transport (no blink — no
  `switching-*` state is ever entered on a 409; `switchState` is unchanged), and
  the switch control is **re-enabled immediately** (the switch was rejected, not
  failed — the user may retry once the in-flight op completes). The 409 is NOT a
  state-machine input. No UI objection — the strings are already in OpenAPI; no
  new design-system surface.
- **Cold-start default icon (feature.md §5 #1, RESOLVED R1 item 6).** On a fresh
  BLE pair, a BLE central connect precedes the first `STATUS` reply, so the
  first icon shown is the **solid Bluetooth** glyph. `TRANSPORT:idle` keeps the
  previous (Bluetooth) icon; the first non-`idle` `TRANSPORT:ble` (no-op) /
  `TRANSPORT:wifi_*` finalizes. No "no icon" transient is shown on the connect
  path. Baked into the §4.4 state machine as the cold-start default.
- **Switch re-entrancy (feature.md §5 #2, RESOLVED R1 item 4).** UI decision:
  **disable the switch control while `SWITCHING:<kind>` / HTTP
  `state:"switching"` is active**, so a second user-triggered switch cannot be
  issued mid-blink. A stray 409 from a race just re-enables the control and
  shows a brief "Switch already in progress" Paper snackbar. Device-side
  re-entrancy semantics (reject/queue/ignore) belong to `@esp32`; the UI doesn't
  depend on them. See §4.4.
- **Switch mid-capture / mid-upload (feature.md §5, NOT resolved by R1).** UI
  side: the capture control is **disabled while a capture is in-flight**
  (the contract already rejects with 409 on `POST /capture` mid-flight), and
  the UI does NOT coordinate the switch with capture/upload — if the device
  rejects a switch mid-capture with `SWITCH_FAILED`/503, the UI just **reverts
  its blink** to the prior solid icon (no extra coordination). Recorded in §4.4;
  not a UI objection (the contract is self-consistent).
- **Inactive radio fully torn down vs idle (feature.md §5, NOT resolved by
  R1).** Only the observable contract (§2.5) matters for the UI — HTTP
  endpoints are only reachable while Wi-Fi is active. The app rule (already
  normative in §2.5): *issue a switch over the currently-active transport;
  after `TRANSPORT:<new>` arrives, issue subsequent commands over the newly
  active transport*. The §4.2 command layer encodes exactly this rule; no UI
  objection (the contract answer is present).
- **`SWITCH` resets the inactivity timer (feature.md §2.3 — YES).** The device
  stays awake through a switch; the UI is unaffected except that no auto-sleep
  can fire while a switch is in flight. Noted in §4.8; not a UI concern.
- **Observing the wifi→ble transition over the transport being torn down.**
  Workable as specified: anchor blink to `SWITCHING:<kind>` (BLE) /
  `state:"switching"` (HTTP 200 from `POST /transport`); resolve to solid on
  the matching `TRANSPORT:<kind>` / `WIFI_READY:<ip>` (ble→wifi) or
  `LINK_READY`+`TRANSPORT:ble` (wifi→ble, BLE-only tokens). The `POST
  /transport` 200 `{state:"switching", transport:"ble"}` then connection
  close (no 503) = **expected teardown of the switch request itself** —
  the HTTP client does NOT flag THAT request's close as a network error;
  `requestSwitch` arms `switching-to-ble` (§4.4) directly from the response
  body. After the close, R3 polls `/status`; the device's HTTP server going
  down then surfaces as a `/status` poll failure ⇒ the `useStatusPoll` hook
  emits one `GOING_TO_SLEEP` token (§4.5c, the durable "device unreachable"
  signal) — but because `switching-to-ble` is already armed, the
  `handleStatusToken` `GOING_TO_SLEEP` patch is treated as the **expected**
  Wi-Fi teardown of a `wifi→ble` switch (it stops the HTTP poll, does NOT
  abort the blink, does NOT enter `btState:'sleeping'`); the blink stays in
  `switching-to-ble` and is resolved by the BLE-side `LINK_READY`+
  `TRANSPORT:ble` (or, on the bounded switch timeout, by `SWITCH_FAILED:ble`/
  503 ⇒ `switch-failed`). When NOT in a switch, the same poll-failure token
  is genuine deep-sleep ⇒ end-of-session (icon → sleep glyph). No contract
  change needed; called out in §4.2/§4.5c because the close has to be
  distinguished from a genuine mid-poll network failure.
- **Accessibility (blink + single icon).** Blink at 1 flash/sec is already
  seizure-safe. React Native ships `AccessibilityInfo.isReduceMotionEnabled()`
  + `reduceMotionChanged`; the icon will render a **non-flashing fallback**
  (solid dimmed target glyph + a small "switching…" text affordance) when
  reduced motion is on. Each substitution carries an a11y label
  (`Bluetooth connected` / `Wi-Fi connected` / `Switching to Wi-Fi…` /
  `Switching to Bluetooth…` / `Transport switch failed`). See §4.4.
- **Concurrent log streams (feature.md §5 #4, RESOLVED R1).** Contract permits
  an HTTP `GET /logs` poll to run concurrently with an active BLE Log Stream
  (one ring buffer, device-owned sync). UI expectation: at most **one** log
  stream active per device in the UI — enabling HTTP polling stops the BLE Log
  Stream subscription and vice versa (uniform viewer). `use-log-streaming.ts`
  enforces mutual exclusion on the app side regardless of device policy.
- **LogsPage paging / `truncated`.** When the device returns `truncated:true`
  the adapter issues an **immediate follow-up fetch** with the returned
  `next_since` (no delay) until a non-truncated page lands or a sane max-page
  cap is hit (UI constant, §4.5). Standard cursor paging — no design-system
  issue; no objection.
- **i18n strings.** New keys needed (see §4.7); additive, no breaking change:
  `common.switchingToWifi`, `common.switchingToBle`, `common.switchFailed`,
  `common.switchInProgress`, `common.transportBle`, `common.transportWifi`,
  `nav.switchTransport`.

## 3. Resolved Objections

- Field: `http.GET /logs` (formerly `http.GET /logs/stream` SSE)
  Issue: The prior §2.4 design required `EventSource` / streaming `Response.body`
  on React Native **native**, which RN ships neither of, and the dependency set
  forbids a new SSE/streaming-fetch client (see the original O1 in the round-0
  draft).
  Resolved by: **feature.md §6 R1 item 1** — replaced SSE with polled
  `GET /logs?since=<ms>&limit=<n>` returning a bounded JSON `LogsPage` of
  `LogStreamEvent` (`contracts/http/openapi.yaml` operationId `listLogs`). The
  `LogStreamEvent` JSON is byte-for-byte identical to the BLE Log Stream notify
  payload (minus the trailing `\n`), pulled via plain `fetch` — no
  `EventSource`, no streaming `Response.body`, no new dependency. Works
  RN-native on the existing stack. Push-via-BLE Log Control/Log Stream is
  unchanged and BLE-only on the control side; a poll MAY run concurrently with
  an active BLE Log Stream (device-owned sync).
  Location: feature.md §2.4 "Log access over HTTP (polled)" + §6 R1 item 1;
  `contracts/http/openapi.yaml` `GET /logs` + `LogsPage` + `LogStreamEvent`.
  Status: resolved (R1)

## 4. Implementation Plan

> Frontend work, concrete and executable without re-deriving. Respects the
> constraints: no breaking changes to existing flows, ≤500 ms latency budget,
> design-system (React Native Paper) compliance, NO new deps (O1 resolved R1 —
> polled `GET /logs` via plain `fetch`). All paths reference real files under
> `ui/src/`. UI-owned constants (poll interval, blink cadence, client-side
> timeouts) are defined inline.

### 4.1 Types & constants (additive, non-breaking)

- `ui/src/types/device.ts`:
  - Extend `DeviceTransport` to `'wifi_sta' | 'wifi_ap' | 'wifi_hotspot' | 'ble' | 'idle'`.
  - Add `Device.switchState?: 'idle' | 'switching' | 'failed'` and
    `Device.switchTarget?: 'ble' | 'wifi'` (drive the blink state machine).
- `ui/src/services/http.ts`:
  - Extend `DeviceTransportSchema` Zod enum with `'ble'`.
  - Add Zod schemas + typed callers: `scanWifi`, `connectWifi`, `startSoftAp`,
    `startHotspot`, `requestSleep`, `capturePhoto`, `switchTransport`,
    `getPrefs` (mirrors existing `putPrefs`), `listLogs(since, limit)` (parses
    `LogsPage`). Each mirrors the `openapi.yaml` response shape and reuses
    `withHttpRetries` / `fetchWithTimeout` (≤500 ms budgets preserved). The
    **existing** `fetchStatus` caller (parses `DeviceStatus`) is reused
    verbatim by the R3 status poller (§4.5c) — no `listEvents` /
    `StatusEventSchema` / `EventsPageSchema` is added (the R3
    `/events`-endpoint design was REMOVED; R3 polls `GET /status` and
    diffs — see §4.5b).
- `ui/src/constants/ble.ts`:
  - `BLE_COMMANDS.SWITCH = (kind: 'ble'|'wifi') => 'SWITCH:${kind}'`.
  - `BLE_PAYLOAD_TOKENS.SWITCHING = 'SWITCHING'`, `SWITCH_FAILED = 'SWITCH_FAILED'`.

### 4.2 Transport-agnostic command layer (new)

- `ui/src/services/commands.ts` (new):
  - `activeTransportOf(device): 'ble' | 'wifi'` — `'ble'` when
    `currentTransport === 'ble'` OR (BLE session connected and currentTransport
    is `idle`/unknown); `'wifi'` when `currentTransport` starts with `wifi_`.
    Encodes the feature.md §2.5 rule the app must follow: *issue a switch over
    the currently-active transport; after `TRANSPORT:<new>` arrives (and, on
    `ble→wifi`, after the expected BLE disconnect), issue subsequent commands
    over the newly active transport* (the hook re-derives `activeTransportOf`
    on every `TRANSPORT:` token and on the consumed `expectingBleTeardown`
    disconnect, so post-switch commands naturally route over the new
    transport).
  - **Active-transport-only dispatch (R2 §2.5).** `dispatchCommand` and
    `requestSwitch` consult `activeTransportOf(device)` and dispatch over
    exactly one transport — the active one. The inactive transport is **not
    attempted**: while BLE is active the HTTP command arm is a no-op/disabled
    (and the HTTP client does not even open a socket), and vice versa. A switch
    is itself dispatched via the active transport (e.g. `SWITCH:wifi` is a BLE
    Command write when BLE is active; `POST /transport {transport:"ble"}` is an
    HTTP call when Wi-Fi is active). No fallback / no dual-dispatch.
  - **`expectingBleTeardown` flag (R2 §2.3 step 4).** Set true by the BLE Status
    handler exactly when a `TRANSPORT:wifi_*` (or `WIFI_READY:<ip>`) arrives
    while `switchState==='switching'` and `switchTarget==='wifi'` — i.e. a
    successful `ble→wifi` resolution, after which the device tears BLE down and
    the BLE central is **disconnected**. The flag is **consumed** (cleared) by
    the BLE disconnect handler (`useDeviceBleSession` / `connect-device.ts`)
    on the very next BLE-central disconnect: when the flag is set, the
    disconnect is treated as the **expected** end of the BLE session, NOT a
    dropped-connection error — so the handler suppresses the
    `btState:'disconnected'` error path, finalizes `switchState` to `'idle'` /
    `currentTransport` to `'wifi_*'`, and flips command dispatch to HTTP
    (`activeTransportOf` now returns `'wifi'`). When the flag is NOT set, a
    BLE-central disconnect is a genuine dropped connection and runs the
    existing error/reconnect path. The flag has a short safety timeout (the
    same bounded switch window already used client-side; if no disconnect
    arrives within it, the flag is cleared and the `wifi` state stands on the
    `TRANSPORT:wifi_*` alone — no stuck flag). The flag is in-memory per-device
    state in `useDeviceBleSession` (not persisted) and is reset on every
    switch start / disconnect / connect.
  - **wifi→ble symmetric case (R2 §2.3 step 4).** The HTTP client already
    treats `POST /transport {transport:"ble"}` responding 200
    `{state:"switching", transport:"ble"}` followed by a connection close
    **without a 503** as **expected teardown** (not a reachability error — see
    §4.2 `transport-switch.ts`); the command layer then awaits the BLE-side
    `LINK_READY`+`TRANSPORT:ble` and, on arrival, `activeTransportOf` flips to
    `'ble'` so subsequent commands dispatch over BLE. The HTTP endpoints
    becoming unreachable after that is implicit (no HTTP command is attempted
    once `activeTransportOf==='ble'`).
  - `dispatchCommand(device, action, args): Promise<NormalizedResult>` where
    `action ∈ {scanWifi, connectWifi, startSoftAp, startHotspot, sleep,
    capture, switchTransport, getPref, setPref, ping, listLogs}`. Selects
    `ble.*` vs the new `http.*` caller based on `activeTransportOf`, returns a
    **normalized result** (e.g. `scanWifi → { networks: string[] }`,
    `connectWifi → { mode, ip }`, `capture → { id }`, `switchTransport →
    { state }`, `listLogs → { entries: LogStreamEvent[], nextSince: number,
    truncated: boolean }`). `listLogs` is HTTP-only (no BLE parity — BLE Log
    Stream is a push subscription, §4.5); dispatched only when
    `activeTransportOf === 'wifi'`.
  - No mutation of existing `ble.ts` writers — they remain the BLE arm.
- `ui/src/services/transport-switch.ts` (new):
  - `requestSwitch(device, target): Promise<{state:'switching'|'active'|'failed'}>`
    over the **currently active** transport (feature.md §2.5 rule). HTTP path
    parses `TransportSwitchResult.state`; recognizes "expected close" for
    `transport:'ble'` (200 `{state:"switching", transport:"ble"}` then close
    WITHOUT a 503 → does NOT trip the reachability-error path on that close;
    awaits the BLE-side `LINK_READY`/`TRANSPORT:ble` instead). A 409 from a
    re-entrant request resolves the promise with `{state:'busy', error:<body>}`
    (the in-flight switch is undisturbed); the caller re-enables the control
    and surfaces a brief Paper snackbar whose text depends on the 409 `error`
    string: `"SWITCH_IN_PROGRESS"` → `Switch already in progress`;
    `"CAPTURE_IN_PROGRESS"` → `Capture in progress — retry switch`;
    `"UPLOAD_IN_PROGRESS"` → `Upload in progress — retry switch`. In all 409
    cases `switchState` is **unchanged** (the 409 is NOT a state-machine input:
    no `switching-*` state is entered, the icon stays solid on the current
    transport, no blink starts), and the switch control is re-enabled
    immediately. A 503 resolves with `{state:'failed'}` so the icon state
    machine reverts.

### 4.3 Status token mapping (BLE side, additive)

- `ui/src/services/ble.ts` `subscribeStatusTokens`: forward `SWITCHING:<kind>`
  and `SWITCH_FAILED:<kind>` (alongside existing `TRANSPORT:` / `PREF:` /
  photo tokens) so `useDeviceBleSession` can drive the state machine.
- `ui/src/utils/wifi-provisioning.ts` `applyBleV2StatusToken`: map
  `SWITCHING:<kind>` → `{ switchState:'switching', switchTarget: kind }`,
  `SWITCH_FAILED:<kind>` → `{ switchState:'failed' }`, and extend
  `applyDeviceTransport` (`ui/src/utils/device-transport.ts`) to map
  `ble → { currentTransport:'ble' }` (no `wifiState` change — does not paint the
  Wi-Fi glyph green).
- `ui/src/hooks/useDeviceBleSession.ts`: on `SWITCHING:` set `switchState`; on
  `TRANSPORT:<new>` clear `switchState` (transition complete → solid); on
  `SWITCH_FAILED:` set `switchState:'failed'` then revert to prior
  `currentTransport` (device re-emits `TRANSPORT:<old>`). The hook already
  queries `STATUS` on connect and subscribes to Status tokens — no new wiring.

### 4.4 Single-transport icon + blink state machine (refactor `ConnectionIcons`)

- `ui/src/utils/transport-icon.ts` (new, pure):
  - `transportIconState(device): 'disconnected' | 'ble' | 'wifi' |
    'switching-to-wifi' | 'switching-to-ble' | 'switch-failed'`.
  - **Final blink state machine (states + wire signals):**

    | State | Entered on (wire signal) | Exited on (wire signal) | Icon shown |
    |---|---|---|---|
    | `disconnected` | no device / `btState:'disconnected'` & no Wi-Fi | pair success → `ble` (cold-start) | (none / sleep glyph) |
    | `ble` (cold-start default) | **pair success** — optimistically set `currentTransport:'ble'` in `ui/src/utils/connect-device.ts` | `SWITCHING:wifi` → `switching-to-wifi` | solid Bluetooth |
    | `ble` (steady) | `TRANSPORT:ble` / `LINK_READY`+`TRANSPORT:ble` / revert `TRANSPORT:ble` after `SWITCH_FAILED:ble` | `SWITCHING:wifi` → `switching-to-wifi` | solid Bluetooth |
    | `wifi` (steady) | `TRANSPORT:wifi_*` / `WIFI_READY:<ip>`+`TRANSPORT:wifi_*` / revert `TRANSPORT:wifi_*` after `SWITCH_FAILED:wifi` | `SWITCHING:ble` → `switching-to-ble` | solid Wi-Fi |
    | `switching-to-wifi` | `SWITCHING:wifi` (BLE) **or** HTTP 200 `{state:"switching", transport:"wifi"}` | `TRANSPORT:wifi_*` / `WIFI_READY:<ip>` → `wifi` (and **set `expectingBleTeardown=true`**: the subsequent BLE-central disconnect is consumed by the disconnect handler to finalize `wifi` + flip dispatch to HTTP — NO error toast/banner); `SWITCH_FAILED:wifi` (BLE) / 503 (HTTP) → `switch-failed` | **blinking Wi-Fi** glyph (opacity 1 Hz, `BLINK_HALF_MS=500`) |
    | `switching-to-ble` | `SWITCHING:ble` (BLE) **or** HTTP 200 `{state:"switching", transport:"ble"}` | `LINK_READY`+`TRANSPORT:ble` → `ble` (the prior HTTP connection's close WITHOUT a 503 is **expected teardown**, not a reachability error — the command layer flips `activeTransportOf` to `'ble'`); `SWITCH_FAILED:ble` / 503 → `switch-failed` | **blinking Bluetooth** glyph |
    | `switch-failed` | `SWITCH_FAILED:<kind>` (BLE) / 503 `Error` (HTTP) | re-emitted `TRANSPORT:<old_kind>` → prior steady state (`ble`/`wifi`) | `Transport switch failed` label; **no stuck blink** — auto-reverts on `TRANSPORT:<old>` |

    Notes:
    - HTTP 409 `Error` is NOT a state-machine input — `switchState` is
      unchanged (no `switching-*` state is ever entered on a 409; the device
      emits NO `SWITCHING:` for a 409-rejected switch). The 409 `error` string
      selects the snackbar text: `"SWITCH_IN_PROGRESS"` → `Switch already in
      progress`; `"CAPTURE_IN_PROGRESS"` → `Capture in progress — retry
      switch`; `"UPLOAD_IN_PROGRESS"` → `Upload in progress — retry switch`.
      In every 409 case the icon stays **solid** on the current transport
      (no blink, no `switch-failed`), the switch control is **re-enabled
      immediately**, and — for the capture/upload cases — the user may retry
      once the in-flight op completes.
    - A 200 `{state:"active"}` (no-op switch to the already-active transport)
      is treated as a steady-state confirmation: no blink, solid icon stays.
    - On a successful `ble→wifi`, the BLE-central disconnect following
      `TRANSPORT:wifi_*` is **expected** and is consumed by the
      `expectingBleTeardown` flag set in the same handler that resolved the
      `wifi` state: it suppresses the `disconnected`-error toast/banner, keeps
      the icon solid on Wi-Fi, and flips `activeTransportOf` to `'wifi'`. The
      disconnect does NOT enter `switchState` (it is not a switch packet).
    - `TRANSPORT:idle` keeps the previous icon (no `disconnected` transient
      during the brief overlap before a `ble`/`wifi_*` arrives).
- `ui/src/components/ConnectionIcons.tsx` (rewrite):
  - Render **exactly one** glyph: `mapIcon('wifi')` for `wifi*` states,
    `mapIcon('bluetooth')` for `ble*` states, plus the existing `sleep` glyph
    for `btState:'sleeping'`. The dual-icon row (`btState`+`wifiState`) is
    replaced by the single transport-derived glyph; `wifiState`/'error' HTTP
    reachability feedback moves to a small spinner/badge beside the single icon
    (preserves the existing `httpRetrying` affordance without a second
    transport glyph).
  - Blink via the existing `Animated.loop(Animated.sequence(timing…))` at
    `BLINK_HALF_MS = 500` (1 flash/sec — seizure-safe), animating the **target**
    glyph's opacity, `useNativeDriver:true`.
  - **Reduced-motion fallback:** subscribe via
    `AccessibilityInfo.isReduceMotionEnabled()` +
    `addEventListener('reduceMotionChanged')`; when on, render the target
    glyph solid (no opacity blink) plus a small `ActivityIndicator` /
    `…`-badge and the `switchingToWifi`/`switchingToBle` text affordance. (Cold-
    start solid Bluetooth and steady-state icons are unaffected by reduced
    motion.)
  - a11y labels (i18n keys §4.7): `${bluetooth} ${connected}` /
    `${wifi} ${connected}` / `switchingToWifi` / `switchingToBle` /
    `switchFailed` / `switchInProgress`. Each `<View accessibilityLabel=…>`
    wraps the single glyph.
- Switch control (wherever the user triggers a switch — a new affordance in
  `SettingsScreen` transport row, §4.6): **disabled** (`disabled` /
  `pointerEvents:'none'`) while `switchState==='switching'` to prevent
  re-entrancy (feature.md §2.3.1). Re-enabled on completion/failure/409.

### 4.5 HTTP log adapter (polled `GET /logs` via plain `fetch`) — REPLACES the prior SSE design

> R1 resolved O1: this is a poller, not a stream. No `EventSource`, no
> streaming `Response.body`, no new dependency; the same `LogStreamEvent` JSON
> feeds the same log viewer the BLE Log Stream path uses.

- `ui/src/services/http-log-poll.ts` (new) — `fetch`-based poller mirroring the
  `ble.ts` log helpers' lifecycle (`start`/`stop`/`subscribe`), exposing one
  observable stream of `LogStreamEvent`:
  - `startLogPoll({baseUrl, since=0, onEvent, onDone, onError})` returns a
    `{stop}` handle.
  - `fetchWithTimeout(`${baseUrl}/logs?since=${since}&limit=${LOG_PAGE_LIMIT}`, {headers: {accept: 'application/json'}})`
    (reuse existing `fetchWithTimeout`, ≤500 ms budget per request); parse
    `LogsPage` with a Zod `LogsPageSchema` (`{entries: LogStreamEvent[],
    next_since: number, truncated: boolean}`).
  - For each `entry` in `entries` (already oldest-first) emit it through
    `onEvent` (same `LogStreamEvent` shape the BLE adapter emits → the existing
    `LogLineReassembler` is NOT needed for HTTP — entries are whole JSON
    objects — but the viewer's `LogStreamEvent` consumer is reused verbatim).
  - Advance the cursor: `since = page.next_since` (the `time` of the last entry
    returned, or the unchanged `since` when the page is empty).
  - **Paging when `truncated:true`:** issue an **immediate follow-up fetch**
    with the returned `next_since` (no delay) up to a `LOG_MAX_FOLLOWUP_PAGES`
    cap per tick (UI constant = 8) to drain a burst fast without a tight loop;
    then resume the cadence below.
  - **Poll cadence (UI-owned):**
    - `LOG_POLL_BASE_MS = 1000` — base "live tail" interval when entries were
      received in the last poll (feels near-live, well inside the ≤500 ms
      per-interaction budget per individual `fetch`, cadence is non-blocking).
    - `LOG_POLL_IDLE_MS = 5000` — back off after `LOG_IDLE_BACKOFF_ROUNDS = 3`
      consecutive empty pages, to save battery/radio on a quiet device.
    - `LOG_PAGE_LIMIT = 200` (matches the `openapi.yaml` `limit` default; the
      contract max is 500 — kept at 200 to bound a single page's parse cost).
    - Re-arm the timer with the resolved delay after each completed poll.
  - Cross-transport mutual exclusion is enforced in `use-log-streaming.ts`
    (§4.5b), NOT here; this module is a single transport's puller.
- `ui/src/hooks/use-log-streaming.ts` (refactor):
  - Select BLE Log Stream subscription vs HTTP `startLogPoll` by
    `activeTransportOf(device)` (BLE path unchanged). On a transport switch
    (`TRANSPORT:<new>`), the hook **tears down the current stream and starts
    the new one** — the same mutual-exclusion rule across transports; starting
    one stops the other (mirrors the BLE singleton). The cursor for the HTTP
    path is preserved across a wifi→ble→wifi round trip via the device uptime
    `time` field (the BLE path has no cursor — it just consumes notifies).
  - The existing batched-flush (`FLUSH_INTERVAL_MS=50`), `MAX_LINES=1000`, and
    `PENDING_HIGH_WATER=200` drop-oldest-half backpressure are reused
    unchanged for both transports (the viewer's bounds; per-transport puller
    just feeds events). A device-emitted drop-marker `LogStreamEvent` is a
    nice-to-have for `@esp32` but NOT a UI blocker.

### 4.5b Status-diff module — `services/status-diff.ts` (NEW R3)

> R3 revises async-over-HTTP: NO `GET /events`, NO `http-event-poll.ts`, NO
> `StatusEvent`/`EventsPage`. Over Wi-Fi the app polls the **existing**
> `GET /status` and diffs consecutive `DeviceStatus` to synthesise the SAME
> `StatusToken {token, arg?}` stream the BLE Status notify parser produces,
> then feeds the shared `handleStatusToken` (§4.5d). Pure, synchronous, no
> `fetch`, no new dependency.

- `ui/src/services/status-diff.ts` (new, pure) — exports:
  - `type StatusToken = { token: string; arg?: string }` (the internal
    normalised shape the BLE Status notify parser already produces; consumed
    by `handleStatusToken`, §4.5d).
  - `diffStatus(prev: DeviceStatus | null, next: DeviceStatus): StatusToken[]`
    — returns the equivalent `StatusToken` sequence, in emission order,
    derived ONLY from durable `DeviceStatus` field changes. Pure function of
    `(prev, next)`; no side effects, no I/O. Emission rules (normative,
    mirroring feature.md §2.4.2):
    | `DeviceStatus` change | Emitted `StatusToken`(s) | BLE parity | Handler effect |
    |---|---|---|---|
    | `current_transport: ble → wifi_sta\|wifi_ap\|wifi_hotspot` (or `idle → wifi_*`) | `TRANSPORT:<new>` | `TRANSPORT:<kind>` | blink → solid Wi-Fi; `expectingBleTeardown` set (consumed on the BLE-central disconnect for `ble→wifi`); `activeTransportOf` flips to `'wifi'` |
    | `current_transport: wifi_* → ble` (or `idle → ble`) | `TRANSPORT:ble` | `TRANSPORT:<kind>` | blink → solid Bluetooth; `activeTransportOf` flips to `'ble'` |
    | `current_transport` unchanged | none | — | — |
    | `mode: IDLE → STA\|AP\|HOTSPOT` with `ip` appearing | `CONNECTED:<mode>` then `WIFI_READY:<ip>` | `CONNECTED:<mode>`/`WIFI_READY:<ip>` double-notify | Wi-Fi provisioning flow resolved; on a switch, the `TRANSPORT:<wifi_*>` that follows resolves the blink |
    | `mode: STA\|AP\|HOTSPOT → IDLE` OR `ip` gone | `WIFI_FAILED` | `WIFI_FAILED` | Wi-Fi provisioning failure path |
    | poll **failure** (no `next` — see §4.5c) | `GOING_TO_SLEEP` | `GOING_TO_SLEEP` (durable effect = "device unreachable") | end-of-session path: the device has torn the HTTP server down for deep sleep (or for a `wifi→ble` switch — symmetric to the `ble→wifi` BLE-central disconnect) |
  - **One-shot tokens are NOT synthesised.** `PONG`, `LINK_READY`,
    `LOG_REFUSED_MTU:<mtu>`, a short-button-press `PHOTO:<id>`/`PHOTO_FAILED`,
    and `GOING_TO_SLEEP` as a discrete event have no durable representation
    in `DeviceStatus` and are NOT emitted by `diffStatus` over Wi-Fi (feature.md
    §2.4.2 scope — they stay BLE-only). Explicitly: `diffStatus` never emits
    `LINK_READY`, `PONG`, `LOG_REFUSED_MTU:*`, `PHOTO:*`, `PHOTO_FAILED`.
    `GOING_TO_SLEEP` is emitted ONLY from a poll-failure (synthesised by the
    `useStatusPoll` hook, §4.5c, calling `handleStatusToken` directly with
    `GOING_TO_SLEEP`), NOT from a `DeviceStatus` field change.
  - **`SWITCHING` is not synthesised — it is the synchronous response of
    `POST /transport`.** A switch requested over HTTP returns 200
    `{state:"switching", transport:<kind>}` synchronously; the command layer's
    `requestSwitch` normalizer (§4.2) drives the `switching-to-*` blink state
    directly from that response (parity with the BLE `SWITCHING:<kind>` token).
    The async completion of the switch is then observed by the `/status` diff
    emitting `TRANSPORT:<new>` (and, on the `ble→wifi` case, the
    `CONNECTED:`/`WIFI_READY:` pair if the diff sees the `mode`/`ip` change
    too). No `SWITCH_FAILED` synthesis: a failed switch surfaces synchronously
    as `POST /transport` 503 (`requestSwitch` → `switchState:'failed'`); after
    it, `/status` still shows the prior `current_transport` (no `TRANSPORT:`
    diff), so the blink reverts (§4.4).
  - Reference: `/contracts/http/openapi.yaml` `DeviceStatus` (the only schema
    `diffStatus` reads). No new contract schema is introduced.

### 4.5c `useStatusPoll` hook (NEW R3) — polls `GET /status`, diffs, feeds the shared handler

- `ui/src/hooks/use-status-poll.ts` (new) — selects BLE Status subscription vs
  HTTP `/status` poll by `activeTransportOf(device)`:
  - **BLE path (unchanged):** the existing `subscribeStatusTokens`
    subscription in `useDeviceBleSession` parses each BLE Status notify into
    a `StatusToken {token, arg?}` and calls `handleStatusToken(device, token,
    {source:'ble'})`. No new BLE wiring.
  - **HTTP path:** while `activeTransportOf(device) === 'wifi'` the hook polls
    the **existing** `http.fetchStatus(baseUrl)` (reused verbatim, parses
    `DeviceStatus` via the existing `DeviceStatusSchema` Zod), keeps the last
    successful `DeviceStatus` snapshot in a ref, and on each successful poll
    calls `diffStatus(prevRef.current, next)` then dispatches each emitted
    `StatusToken` to `handleStatusToken(device, token, {source:'http'})` in
    emission order; `prevRef.current = next` after. On the first successful
    poll after the hook starts (no `prev`), `diffStatus` is called with
    `prev = null` — which emits ONLY a `TRANSPORT:<current_transport>` token
    if `current_transport` is a non-`idle` Wi-Fi kind (so the blink state
    machine anchors on the freshly-observed transport); no `CONNECTED:`/
    `WIFI_READY:`/`WIFI_FAILED` is emitted on the first snapshot (a `mode`/`ip`
    change is only meaningful relative to a prior snapshot).
  - **Poll-failure ⇒ `GOING_TO_SLEEP`.** A `fetchStatus` failure (timeout /
    connection refused / non-2xx, after `withHttpRetries` exhausts) is the
    durable "device unreachable" signal — the hook calls
    `handleStatusToken(device, {token:'GOING_TO_SLEEP'}, {source:'http'})`
    ONCE on the first failure after a successful poll, then STOPS polling
    (the device has torn the HTTP server down for deep sleep or for a
    `wifi→ble` switch). This is the symmetric expected-teardown signal to the
    `ble→wifi` BLE-central disconnect consumed by `expectingBleTeardown` (R2);
    on the `wifi→ble` path the `POST /transport` 200 `{state:"switching",
    transport:"ble"}` already armed `switching-to-ble` (§4.2/§4.4), so the
    poll failure is the expected close, NOT a reachability error. The
    `handleStatusToken` `GOING_TO_SLEEP` patch is **disambiguated by
    `switchState`**: when `switchState==='switching'` & `switchTarget==='ble'`
    it treats the token as the expected Wi-Fi teardown of a `wifi→ble` switch
    — it stops the HTTP poll but does **NOT** enter `btState:'sleeping'`, does
    **NOT** abort the blink (`switching-to-ble` stays), and does **NOT** show
    the sleep glyph; the blink resolves on the BLE-side `LINK_READY`+
    `TRANSPORT:ble` (BLE-only tokens, observed once the BLE arm is up) or, on
    the bounded switch timeout, on `SWITCH_FAILED:ble`/503 ⇒ `switch-failed`.
    When `switchState!=='switching'` the token is genuine deep-sleep ⇒
    end-of-session (icon → sleep glyph, the existing BLE-path
    `GOING_TO_SLEEP` behaviour). Subsequent BLE-side `LINK_READY`+
    `TRANSPORT:ble` (once the BLE central connects) resolves the blink — but
    `LINK_READY` is a BLE-only token (§2.4.2); over the diff alone the
    `current_transport: wifi_* → ble` flip (observed via BLE Status once the
    BLE arm is up) resolves the state.
  - **Poll cadence (UI-owned, justified):**
    - `STATUS_POLL_BASE_MS = 1000` — base interval. `/status` is a small JSON
      payload (7 fields); a single `fetch` resolves well under the ≤500 ms
      per-interaction budget; the cadence itself is non-blocking (the timer
      re-arms after each completed poll, never a tight loop). Coarser than the
      earlier `/events` design (500 ms) because the diff carries only durable
      state — a sub-second transport flip is observable at 1 s cadence.
    - `STATUS_POLL_IDLE_MS = 5000` — back off after
      `STATUS_IDLE_BACKOFF_ROUNDS = 3` consecutive polls with no `DeviceStatus`
      field change, to save battery/radio on a quiet device. A durable change
      on the next poll re-arms the base cadence.
    - No `truncated`/paging — `/status` returns a single `DeviceStatus`
      object (no cursor).
  - **Transport-switch teardown/restart.** On a `TRANSPORT:<new>` token (BLE
    notify or diff output), the hook tears down the current arm and starts the
    new one — exactly the same mutual-exclusion rule `use-log-streaming`
    (§4.5) enforces for logs. Switching `ble→wifi` stops the BLE Status
    subscription (already owned by the session hook) and starts the
    `useStatusPoll` HTTP poll; switching `wifi→ble` stops the HTTP poll and
    starts the BLE Status subscription. Both the log arm and the status arm
    restart on each transport switch (`use-log-streaming` for logs,
    `useStatusPoll` for status), started/stopped together on `TRANSPORT:<new>`.
  - **No cross-poll mutual exclusion detail with the log poll.** `/status`
    and `/logs` are independent polls with independent cadences
    (`STATUS_POLL_*` vs `LOG_POLL_*`); both run while Wi-Fi is active. A
    shared scheduler would be a refinement, not a correctness requirement —
    the two `fetch` calls are cheap and the `fetchWithTimeout` helper already
    bounds per-request cost.

### 4.5d Shared Status-token handler (NEW R3) — single code path fed from BOTH transports

- `ui/src/services/status-handler.ts` (new, pure):
  - `handleStatusToken(device, {token, arg?}, opts?: {source?: 'ble'|'http'}):
    Partial<Device>` — the ONE notification-handling code path fed from BOTH
    transports (R3 payoff). Pure: given the current `device` and a parsed
    `{token, arg?}` row, returns the `Partial<Device>` patch (and dispatches
    side-effects via callbacks — Photos Notification Center entry, transport
    transition resolution, `expectingBleTeardown` set/clear, etc.) so the
    caller (`useDeviceBleSession` for BLE / `useStatusPoll` for HTTP
    `/status`-diff) applies it via a single `setDevice`/reducer.
  - Token coverage mirrors the BLE vocabulary (feature.md §2.1.2 +
    `gatt-profile.yaml`): `LINK_READY`, `PONG`, `NETWORKS:<csv>`,
    `CONNECTED:<mode>`, `WIFI_READY:<ip>`, `WIFI_FAILED`,
    `LOG_REFUSED_MTU:<mtu>`, `GOING_TO_SLEEP`, `TRANSPORT:<kind>`,
    `PREF:<value>`, `PHOTO:<id>`, `PHOTO_FAILED`, `SWITCHING:<kind>`,
    `SWITCH_FAILED:<kind>`. **Unknown tokens MUST be ignored** (returns `{}`).
    Over the HTTP path the only tokens `handleStatusToken` is actually called
    with are: `TRANSPORT:<kind>`, `CONNECTED:<mode>`, `WIFI_READY:<ip>`,
    `WIFI_FAILED` (from `diffStatus`), and `GOING_TO_SLEEP` (from a poll
    failure). The one-shot branches (`PONG`, `LINK_READY`,
    `LOG_REFUSED_MTU:<mtu>`, `PHOTO:<id>`, `PHOTO_FAILED`, `SWITCHING:<kind>`,
    `SWITCH_FAILED:<kind>`) are BLE-path-only in practice (over Wi-Fi those
    are synchronous HTTP responses, applied by the command-layer normalizer,
    §4.2) — but they remain handled here so the BLE path keeps its single
    entry point.
  - **Blink state machine (§4.4) is source-agnostic.** `SWITCHING:<kind>` →
    `{switchState:'switching', switchTarget: kind}` (BLE only); over HTTP the
    `requestSwitch` normalizer sets the same `switchState`/`switchTarget` from
    the 200 `{state:"switching", transport:<kind>}` response body. `TRANSPORT:
    <new>` clears `switchState` and produces the steady-state patch (and, for
    `ble→wifi_*` while `switchState==='switching'` & `switchTarget==='wifi'`,
    sets `expectingBleTeardown`); `WIFI_READY:<ip>` resolves to `wifi`;
    `LINK_READY`+`TRANSPORT:ble` (BLE only) resolves to `ble`. The handler's
    logic does NOT branch on `opts.source` — `source` is metadata for
    telemetry/de-dup only.
  - **Idempotency / no-double-counting (feature.md §2.4.2).** The
    `PHOTO:<id>` branch updates the latest-known photo id + Notification
    Center entry; it is only exercised over BLE (a short-button-press, no
    central subscribed). Over Wi-Fi the Photos screen consumes
    `POST /capture` → `CaptureResult.id` from the response body via the
    command layer (§4.2) — `handleStatusToken` is NOT called with `PHOTO:<id>`
    from the `/status` diff. The handler is still written idempotently (a
    small in-memory LRU `PHOTO_DEDUP_LRU_SIZE = 16` de-dups on the photo id)
    so a short-button-press duplicate over BLE does not double-count in the
    Photos screen / Notification Center. `GOING_TO_SLEEP` is idempotent
    (an end-of-session signal; over Wi-Fi it is only the poll-failure instance,
    never duplicated by a command response — `POST /sleep` returns
    `SleepResult` handled by the command layer). `SWITCHING`/`TRANSPORT`/
    `LINK_READY` are naturally idempotent (state-machine inputs resolving to
    the same target state).
  - Existing `ui/src/utils/wifi-provisioning.ts` `applyBleV2StatusToken` and
    `ui/src/utils/device-transport.ts` `applyDeviceTransport` are refactored
    to delegate to / be called by `handleStatusToken` (the pure helpers stay
    as the per-token mappers; the new module is the transport-agnostic entry
    point that picks the mapper by token name). Additive — the BLE path keeps
    its existing call shape internally; callers now route through the shared
    handler.

### 4.6 Screens / navigation

- No new routes. `expo-router` file routing unchanged.
- `ui/src/screens/SettingsScreen.tsx`: the existing "Transport" row
  (`settings.transport`) becomes the live transport indicator + a switch
  affordance (Wi-Fi ⇄ Bluetooth) calling `transport-switch.requestSwitch`;
  disabled while `switchState==='switching'`; on a 409 shows a Paper snackbar
  chosen by the 409 `error` string (`SWITCH_IN_PROGRESS` →
  `Switch already in progress`; `CAPTURE_IN_PROGRESS` → `Capture in progress —
  retry switch`; `UPLOAD_IN_PROGRESS` → `Upload in progress — retry switch`)
  and **re-enables the control immediately** in all three cases; the icon
  stays solid (no blink) on every 409. The 409 is not a state-machine input.
- `ui/src/components/WifiSetup.tsx`: route `scanWifi` / `connectWifi` /
  `startAccessPoint` through `commands.dispatchCommand` (so the same panel
  works once Wi-Fi is the active transport, over HTTP).
- Photo capture / sleep / prefs flows that currently call `ble.*` directly are
  repointed at `commands.dispatchCommand`. The capture control is **disabled
  while a capture is in-flight** (the contract 409 on `POST /capture`
  mid-flight is the guard; the UI does not coordinate capture with switch —
  a `SWITCH_FAILED`/503 mid-blink just reverts the icon).

### 4.7 i18n (additive)

`ui/src/i18n/translations/{en,fr}.ts`:
- `common.transportBle` / `common.transportWifi` (`Bluetooth` / `Wi-Fi`,
  already present — reused).
- `common.switchingToWifi` — `Switching to Wi-Fi…` / `Bascule vers Wi-Fi…`.
- `common.switchingToBle` — `Switching to Bluetooth…` / `Bascule vers Bluetooth…`.
- `common.switchFailed` — `Transport switch failed` / `Échec de la bascule`.
- `common.switchInProgress` — `Switch already in progress` /
  `Bascule déjà en cours`.
- `common.switchBusyCapture` — `Capture in progress — retry switch` /
  `Capture en cours — réessayer la bascule`.
- `common.switchBusyUpload` — `Upload in progress — retry switch` /
  `Envoi en cours — réessayer la bascule`.
- `nav.switchTransport` — `Switch active transport` / `Changer de transport actif`.
- Type interface updated in `index.ts`.

### 4.8 Latency & performance budget

- All new HTTP control calls reuse `withHttpRetries`/`fetchWithTimeout`; the
  ≤500 ms per-interaction budget is preserved (commands are on-demand; status
  tokens are on-change; switch is on-demand). The `GET /logs` poll cadence is
  non-blocking (a single `fetch` resolves well under 500 ms; the cadence itself
  is 1 s / 5 s backoff).
- Icon re-render: the `Animated` opacity loop is `useNativeDriver:true` (off the
  JS thread), as today — no JS-thrash.
- Log viewer flush at 50 ms windows (existing) keeps render cost flat under a
  fast poll batch; the drop-oldest-half guard bounds memory.
- `SWITCH` resets the inactivity timer (feature.md §2.3) — the device stays
  awake through a switch, so no auto-sleep fires mid-blink; the UI does not
  need a guard for that case.

### 4.9 Tests (headless Jest + BLE/HTTP mocks under `ui/src/**/__tests__/` and `ui/tests/`)

- `ui/src/services/__tests__/ble.test.ts`: extend — `SWITCHING:wifi` /
  `SWITCH_FAILED:ble` are forwarded by `subscribeStatusTokens`; unknown tokens
  still ignored.
- `ui/src/utils/__tests__/device-transport.test.ts`: `applyDeviceTransport('ble')`
  → `{ currentTransport:'ble' }` (no `wifiState`).
- `ui/src/utils/__tests__/wifi-provisioning.test.ts`: `applyBleV2StatusToken`
  maps `SWITCHING:wifi` / `SWITCH_FAILED:ble`; `TRANSPORT:ble` maps.
- `ui/src/services/__tests__/commands.test.ts` (new): `dispatchCommand` selects
  BLE vs HTTP by `activeTransportOf`; normalized result shapes match for both
  radios (e.g. `scanWifi` over BLE `NETWORKS:csv` vs HTTP `WifiScanResult`);
  `listLogs` is HTTP-only.
- `ui/src/services/__tests__/transport-switch.test.ts` (new): HTTP 200
  `state:'switching'` + connection-close for `transport:'ble'` is **not**
  flagged as a reachability error; HTTP 503 → `switchState:'failed'`; HTTP 409
  → `{state:'busy', error}` (in-flight undisturbed) for all three `error`
  strings (`SWITCH_IN_PROGRESS` / `CAPTURE_IN_PROGRESS` /
  `UPLOAD_IN_PROGRESS`) and selects the right snackbar surface; a 409 never enters
  `switching-*`.
- `ui/src/hooks/__tests__/useDeviceBleSession.test.ts` (extend): the
  `expectingBleTeardown` flag is set on `TRANSPORT:wifi_*` while
  `switchState==='switching'` & `switchTarget==='wifi'`; the very next BLE-
  central disconnect with the flag set does NOT run the error/reconnect path
  and finalizes `wifi` + HTTP dispatch; without the flag a disconnect runs the
  existing error path; the flag clears on its short safety timeout and on
  every switch start/disconnect/connect.
- `ui/src/services/__tests__/http-log-poll.test.ts` (new): mock `fetch` returns
  `LogsPage` pages; cursor advances via `next_since`; `truncated:true` drains
  via immediate follow-ups up to `LOG_MAX_FOLLOWUP_PAGES`; idle backoff after
  `LOG_IDLE_BACKOFF_ROUNDS` empty pages; stop handle cancels the timer.
- `ui/src/components/__tests__/transport-icon.test.tsx` (new): pure
  `transportIconState` for every transition in the §4.4 table (incl.
  cold-start `ble` default + `switch-failed` auto-revert) + reduced-motion
  fallback path + a11y labels.
- `ui/src/hooks/__tests__/use-log-streaming.test.ts`: BLE-vs-HTTP selection by
  `activeTransportOf`; mutual exclusion (starting HTTP poll stops BLE sub and
  vice versa); transport-switch tears down + restarts the right arm.
- `ui/src/services/__tests__/status-diff.test.ts` (NEW R3): pure `diffStatus`
  of consecutive `DeviceStatus` fixtures asserts the emitted `StatusToken[]`
  per the §4.5b table — `current_transport: ble → wifi_sta` ⇒
  `[{token:'TRANSPORT', arg:'wifi_sta'}]`; `mode: IDLE → STA` with `ip`
  appearing ⇒ `[{token:'CONNECTED',arg:'STA'},{token:'WIFI_READY',arg:'<ip>'}]`;
  `mode: STA → IDLE` / `ip` gone ⇒ `[{token:'WIFI_FAILED'}]`; unchanged
  consecutive snapshots ⇒ `[]`; a switching-to-wifi target diff produces the
  SAME `TRANSPORT:wifi_sta` token whose consumption by `handleStatusToken`
  sets `expectingBleTeardown` and drives the blink → solid Wi-Fi identically
  to the BLE-path token input.
- `ui/src/services/__tests__/status-handler.test.ts` (NEW R3): the shared
  handler drives identically from a BLE Status notify AND a `diffStatus`
  output (the R3 payoff):
  - `TRANSPORT:wifi_sta` (from a `/status` diff) resolves `switching-to-wifi`
    → `wifi` AND sets `expectingBleTeardown` when `switchState==='switching'`
    & `switchTarget==='wifi'` (so the subsequent BLE-central disconnect is
    consumed) — identical to the BLE-path token;
  - `CONNECTED:STA` + `WIFI_READY:192.168.1.42` (from a diff) feed the Wi-Fi
    provisioning resolution;
  - `WIFI_FAILED` (from a diff) feeds the Wi-Fi failure path;
  - `GOING_TO_SLEEP` (synthesised by `useStatusPoll` on a poll failure) with
    `switchState==='switching'` & `switchTarget==='ble'` does NOT abort the
    `switching-to-ble` blink and does NOT enter `btState:'sleeping'`
    (expected Wi-Fi teardown of a `wifi→ble` switch); with `switchState!=='switching'`
    it IS the genuine deep-sleep end-of-session (icon → sleep glyph);
  - `PHOTO:42` updates the latest-known id + Notification Center, AND a
    duplicate `PHOTO:42` (a short-button-press duplicate over BLE) is a no-op
    under the `PHOTO_DEDUP_LRU_SIZE` guard (idempotency / no-double-counting);
  - one-shot tokens absent from the Wi-Fi diff (`PONG`, `LINK_READY`,
    `LOG_REFUSED_MTU:*`, `PHOTO_FAILED`) are asserted to NOT be synthesised
    by `diffStatus` — only the BLE path exercises their handler branches.
- `ui/src/hooks/__tests__/use-status-poll.test.ts` (NEW R3): BLE-vs-HTTP
  selection by `activeTransportOf`; on Wi-Fi mocks `http.fetchStatus` returning
  consecutive `DeviceStatus` snapshots, asserts `diffStatus` is called and
  each emitted `StatusToken` is dispatched to `handleStatusToken`; first poll
  with no `prev` emits only a `TRANSPORT` token for the non-`idle` Wi-Fi kind;
  a `fetchStatus` rejection emits ONE `GOING_TO_SLEEP` and STOPS polling;
  during `switching-to-ble` the poll-failure `GOING_TO_SLEEP` does NOT abort
  the blink; transport-switch tears down + restarts the right arm (BLE Status
  sub ↔ HTTP poll); idle backoff after `STATUS_IDLE_BACKOFF_ROUNDS` no-change
  polls; `stop` cancels the timer.
- `ui/tests/e2e/web/03_status_poll_over_http/status_poll_over_http.spec.ts`
  (NEW R3, Playwright): on a Wi-Fi-active Prism mock, the app issues
  `POST /transport {transport:"wifi"}` (or starts post a `ble→wifi` mock), then
  polls `GET /status`; Prism returns `DeviceStatus` with
  `current_transport:"ble"` then `"wifi_sta"` on consecutive polls; asserts the
  transport icon resolves to solid Wi-Fi (a11y label `Wi-Fi connected`) from
  the diff — NO BLE connection is involved in the resolution path (the Bumble
  mock is idle / never advertised for this journey); a second poll where
  `mode:"STA"`+`ip:"192.168.1.42"` appears asserts the Wi-Fi provisioning
  resolved via the diff-fed `CONNECTED:STA`/`WIFI_READY:192.168.1.42` tokens;
  a Prism `/status` 503-after-503 (server gone) asserts the icon does NOT enter
  an error toast on a non-switch poll failure (end-of-session sleep glyph),
  while a mid-`switching-to-ble` poll failure keeps the Bluetooth blink (no
  `Sleeping` glyph). Plain `fetch`, no `EventSource`.

## 5. Commit Plan

> Ordered, atomic Conventional Commit subjects (≤50 chars), one sentence each.
> Run `yarn run check` after each.

1. `feat(types): add ble to DeviceTransport + switch state` — extend the
   transport union, Zod schema, and `Device` switch fields.
2. `feat(ble): add SWITCH command + SWITCHING/FAILED tokens` — constants +
   `subscribeStatusTokens` forwarding + `applyDeviceTransport('ble')`.
3. `feat(http): add transport parity control endpoints` — Zod schemas +
   callers for wifi scan/connect/ap/hotspot, sleep, capture, prefs, transport.
4. `feat(commands): transport-agnostic command layer` — `services/commands.ts`
   dispatch over active transport with normalized results.
5. `feat(transport): request switch over active transport` —
   `services/transport-switch.ts` + 409/503 + expected-close handling for
   switch-to-ble.
6. `feat(ui): single transport icon with blink state machine` — rewrite
   `ConnectionIcons`, add `transport-icon.ts`; cold-start solid Bluetooth;
   reduced-motion fallback + a11y.
7. `feat(settings): add transport switch affordance` — disabled while
   switching; 409 snackbar; wired to the command layer.
8. `feat(wifi): route provisioning through command layer` — `WifiSetup` uses
   `dispatchCommand` (BLE today, HTTP when Wi-Fi active).
9. `feat(logs): polled GET /logs adapter via plain fetch` — `http-log-poll.ts`
   with `next_since` cursor + `truncated` follow-ups + idle backoff;
   `use-log-streaming` selection/mutual-exclusion across transports.
10. `feat(i18n): add switching-transport strings` — en + fr keys + types.
11. `test(ui): cover transport parity + icon state machine` — Jest specs §4.9
    (pre-R3 entries: `ble`, `device-transport`, `wifi-provisioning`,
    `commands`, `transport-switch`, `useDeviceBleSession`, `http-log-poll`,
    `transport-icon`, `use-log-streaming`).
12. `feat(ui): shared status-token handler` — `status-handler.ts` consumed by
    both the BLE Status notify parser and the `/status`-diff path (R3 parity
    payoff, single code path).
13. `feat(ui): status-diff module over GET /status` — `services/status-diff.ts`
    `(prev, next) => StatusToken[]` mapping `DeviceStatus` field changes to
    the BLE-parity tokens (R3 — no new endpoint/schema/dependency).
14. `feat(ui): useStatusPoll hook with transport mutex` — polls existing
    `GET /status`, diffs, feeds `handleStatusToken`; poll-failure ⇒
    `GOING_TO_SLEEP` (disambiguated by `switchState`); BLE-vs-HTTP teardown/
    restart on `TRANSPORT:<new>`.
15. `test(ui): cover status-diff + shared handler parity` — Jest specs §4.9
    (R3 entries: `status-diff`, `status-handler`, `use-status-poll`) +
    Playwright `status_poll_over_http.spec.ts`.

## 6. Test Plan

> Full-stack End-to-End under `ui/tests/e2e/`, real Expo UI vs simulated device.
> Prism mocks the HTTP side from `/contracts/http/openapi.yaml` (now including
> `GET /logs`); Bumble mocks BLE from `/contracts/ble/gatt-profile.yaml`. Run
> `pytest ui/tests/e2e -q` (or the `e2e-feature` skill). Journey folders mirror
> the firmware suite.

### 01_system_ready/test_single_transport_icon — `01_system_ready/single_transport_icon.yaml`
- **User Story**: On connect, exactly one transport icon is shown (solid
  Bluetooth on cold BLE pair); a `TRANSPORT:idle` keeps it; the first
  non-idle `TRANSPORT:ble` finalizes the solid Bluetooth icon.
- **Simulated state**: Bumble advertises `baby`; on subscribe, Status emits
  `TRANSPORT:idle` then `TRANSPORT:ble`.
- **Assertions**: the device tile/AP icon has an a11y label
  `Bluetooth connected`; no Wi-Fi glyph is rendered.

### 02_nominal_capture/test_switch_ble_to_wifi — `02_nominal_capture/switch_ble_to_wifi.yaml`
- **User Story**: User switches BLE→Wi-Fi; the Wi-Fi icon blinks through the
  transition then turns solid; a subsequent CAPTURE is dispatched over HTTP.
- **Simulated state**: BLE Status emits `SWITCHING:wifi` → `CONNECTED:STA` →
  `WIFI_READY:192.168.1.42` → `TRANSPORT:wifi_sta`; Prism `POST /capture` → 200
  `CaptureResult { id: 7 }`.
- **Assertions**: during `SWITCHING`, the icon a11y label is
  `Switching to Wi-Fi…`; after `TRANSPORT:wifi_sta` it is `Wi-Fi connected`;
  the capture round-trip lands on `POST /capture` (not the BLE Command char)
  and the notification carries the contract id `7`.
- **R2 Assertions (added)**: after `TRANSPORT:wifi_sta`, the Bumble central
  disconnects (BLE stack torn down); the app treats it as the EXPECTED end of
  the BLE session — **NO** error toast / banner / `Bluetooth disconnected`
  snackbar is surfaced; the icon stays solid Wi-Fi; the post-switch CAPTURE is
  dispatched over HTTP (not BLE), confirming `activeTransportOf` flipped to
  `'wifi'` on the consumed `expectingBleTeardown` disconnect.

### 02_nominal_capture/test_switch_wifi_to_ble — `02_nominal_capture/switch_wifi_to_ble.yaml`
- **User Story**: User switches Wi-Fi→BLE; the Bluetooth icon blinks then turns
  solid; the HTTP connection's expected close (no 503) is not treated as an
  error/end-of-session.
- **Simulated state**: Prism `POST /transport` → 200
  `{transport:'ble', state:'switching'}` then closes; Bumble Status emits
  `LINK_READY` → `TRANSPORT:ble`.
- **Assertions**: icon label becomes `Switching to Bluetooth…` then
  `Bluetooth connected`; no reachability-error toast/banner from the close.

### 02_nominal_capture/test_control_over_http_after_switch — `02_nominal_capture/control_over_http_after_switch.yaml`
- **User Story**: After a successful BLE→Wi-Fi switch, a control command
  (`scanWifi`) is dispatched over HTTP and consumed uniformly.
- **Simulated state**: post-switch `TRANSPORT:wifi_sta`; Prism
  `POST /wifi/scan` → 200 `WifiScanResult { networks: ["HomeWiFi","GuestNet"] }`.
- **Assertions**: the networks panel lists both SSIDs (same shape the BLE
  `NETWORKS:csv` path produces); no BLE Command write occurs.

### 03_robustness_and_limits/test_switch_failed_reverts — `03_robustness_and_limits/switch_failed_reverts.yaml`
- **User Story**: A failed switch reverts to the prior active transport and the
  icon returns to solid (no stuck blink).
- **Simulated state**: BLE `SWITCH_FAILED:wifi` then `TRANSPORT:ble` (revert);
  over HTTP the equivalent is Prism `POST /transport` → 503, then
  `GET /status` `current_transport:'ble'`.
- **Assertions**: icon briefly `Transport switch failed` then `Bluetooth
  connected`; switch control re-enabled.

### 03_robustness_and_limits/test_switch_in_progress_409 — `03_robustness_and_limits/switch_in_progress_409.yaml`
- **User Story**: A re-entrant switch (race) returns 409; the in-flight switch
  continues and the UI surfaces it without a stuck state.
- **Simulated state**: a first `POST /transport {transport:'wifi'}` → 200
  `{state:'switching'}`; a second `POST /transport` mid-flight → 409
  `{error:"SWITCH_IN_PROGRESS"}`; the first completes with
  `TRANSPORT:wifi_sta`.
- **Assertions**: a brief `Switch already in progress` Paper snackbar appears;
  the blink continues uninterrupted; after `TRANSPORT:wifi_sta` the icon is
  solid Wi-Fi.

### 03_robustness_and_limits/test_switch_busy_capture_409 — `03_robustness_and_limits/switch_busy_capture_409.yaml`
- **User Story (R2)**: A switch request arriving while a capture is in flight
  is rejected with HTTP 409 `{"error":"CAPTURE_IN_PROGRESS"}`; the in-flight
  capture is NOT aborted; the icon stays **solid** (no blink, no
  `switch-failed`); the switch control is re-enabled immediately; the user may
  retry once the capture completes.
- **Simulated state**: Wi-Fi active; a `POST /capture` in flight (Prism has not
  yet returned); the user taps Switch→BLE; Prism `POST /transport` → 409
  `{"error":"CAPTURE_IN_PROGRESS"}`; the in-flight `POST /capture` then
  completes 200 `{id:7}`; a subsequent `POST /transport` → 200
  `{state:"switching", transport:"ble"}` succeeds.
- **Assertions**: the icon stays solid Wi-Fi (NO `switching-to-ble` state is
  entered — `switchState` unchanged); a `Capture in progress — retry switch`
  Paper snackbar appears; the switch control is re-enabled within the ≤500 ms
  budget; after the capture completes, the retry succeeds and the Bluetooth
  icon blinks normally.

### 03_robustness_and_limits/test_switch_busy_upload_409 — `03_robustness_and_limits/switch_busy_upload_409.yaml`
- **User Story (R2)**: A switch request arriving while an upload is in flight
  is rejected with HTTP 409 `{"error":"UPLOAD_IN_PROGRESS"}`; the in-flight
  upload is NOT aborted; the active transport is unchanged; the UI surfaces a
  `Upload in progress — retry switch` snackbar, keeps the icon solid, and
  re-enables the control.
- **Simulated state**: Wi-Fi active; a `POST /upload` in flight; the user taps
  Switch→BLE; Prism `POST /transport` → 409
  `{"error":"UPLOAD_IN_PROGRESS"}`; the upload then completes 200
  `UploadResult`; a subsequent switch attempt → 200 `{state:"switching"}`.
- **Assertions**: icon solid Wi-Fi throughout (no blink); the
  `Upload in progress — retry switch` snackbar appears; control re-enabled;
  retry after upload completion proceeds to a normal `switching-to-ble` blink.

### 03_robustness_and_limits/test_expected_ble_disconnect_after_switch — `03_robustness_and_limits/expected_ble_disconnect_after_switch.yaml`
- **User Story (R2)**: On a successful `ble→wifi`, the BLE central disconnect
  that follows `TRANSPORT:wifi_*` is the EXPECTED end of the BLE session — the
  app does NOT surface it as a dropped-connection error; the Wi-Fi icon stays
  solid and command dispatch flips to HTTP.
- **Simulated state**: BLE `SWITCHING:wifi` → `CONNECTED:STA` →
  `WIFI_READY:192.168.1.42` → `TRANSPORT:wifi_sta`; then Bumble drops the BLE
  central connection (BLE stack torn down per §2.5); Prism `POST /capture` →
  200 `{id:7}` succeeds.
- **Assertions**: BLE `expectingBleTeardown` is set on `TRANSPORT:wifi_sta`;
  the subsequent BLE-central disconnect is consumed by it — NO
  `Bluetooth disconnected` / reachability toast or banner is shown; the icon
  stays solid `Wi-Fi connected`; `switchState` does NOT enter `switch-failed`;
  a follow-up `capture` dispatches over HTTP (not BLE), confirming
  `activeTransportOf` flipped to `'wifi'` on the consumed disconnect.

### 03_robustness_and_limits/test_log_poll_over_http — `03_robustness_and_limits/log_poll_over_http.yaml`
- **User Story**: With Wi-Fi active, the log viewer pulls `GET /logs` pages and
  renders the same `LogStreamEvent` shape the BLE Log Stream produces; enabling
  the BLE Log Stream while an HTTP poll is running displaces it (mutual
  exclusion).
- **Simulated state**: post-switch `TRANSPORT:wifi_sta`; Prism
  `GET /logs?since=0&limit=200` → 200 `LogsPage { entries: [ {level:30,
  tag:"WIFI", msg:"connected", time:123456, v:0} ], next_since:123456,
  truncated:false }`; a subsequent page returns `truncated:true` with a
  follow-up `next_since` to drain.
- **Assertions**: `LogsSection` shows the line(s); the cursor advances and
  follow-up pages drain a truncated burst; switching the active transport to
  BLE stops the HTTP poll and starts the BLE Log Stream subscription (and vice
  versa); the same viewer consumes both shapes. A slow-consumer burst does not
  crash (drop-oldest-half).

### 03_robustness_and_limits/test_reduced_motion_blink — `03_robustness_and_limits/reduced_motion_blink.yaml`
- **User Story**: With reduced motion enabled, the switching icon does not
  flash; the solid target glyph + a small affordance conveys the transition.
- **Simulated state**: device `AccessibilityInfo.isReduceMotionEnabled()` true;
  BLE `SWITCHING:wifi`.
- **Assertions**: no opacity animation on the icon; label `Switching to Wi-Fi…`
  still announced; no rapid flash (WCAG seizure threshold respected).

### 03_robustness_and_limits/test_status_poll_over_http — `03_robustness_and_limits/status_poll_over_http.yaml` (NEW R3)
- **User Story (R3)**: Over Wi-Fi (no BLE connection in this journey) the app
  polls the existing `GET /status`, diffs consecutive `DeviceStatus` snapshots,
  and the transport icon resolves to solid Wi-Fi from the diff. A
  provisioning-mode change reaches the UI via the diff-fed
  `CONNECTED:STA`/`WIFI_READY:<ip>` tokens; a poll failure during a
  `switching-to-ble` does NOT abort the Bluetooth blink and does NOT enter the
  sleep glyph (expected Wi-Fi teardown of a `wifi→ble` switch).
- **Simulated state**: Bumble idle (no advertised `baby`); Prism serves
  `GET /status` returning two consecutive snapshots — first
  `{mode:"IDLE", current_transport:"ble", provisioning_strategy:"rejoin_first",
  storage_free:1073741824}`, then
  `{mode:"STA", current_transport:"wifi_sta", ip:"192.168.1.42",
  ssid:"HomeWiFi", rssi:-47, provisioning_strategy:"rejoin_first",
  storage_free:1073741824}`. For the poll-failure sub-journey, the app first
  issues `POST /transport {transport:"ble"}` → 200 `{state:"switching",
  transport:"ble"}` (arming `switching-to-ble`), then Prism `/status` returns
  503/timeout on subsequent polls.
- **Assertions**: the transport icon a11y label transitions to
  `Wi-Fi connected` after the `current_transport:"ble → "wifi_sta"` diff (NO
  BLE link involved — the resolution comes from the diff-fed
  `TRANSPORT:wifi_sta`); the `mode:"IDLE → "STA"` + `ip` appearing diff drives
  the Wi-Fi provisioning resolved state via the synthesised
  `CONNECTED:STA`+`WIFI_READY:192.168.1.42` tokens; during `switching-to-ble`,
  a `/status` poll failure keeps the Bluetooth blink (no `Sleeping` glyph, no
  reachability error toast); when NOT mid-switch, a poll failure resolves to
  the end-of-session sleep glyph. Plain `fetch` only — no `EventSource` / no
  `GET /events` request is issued by the app on this journey.

## Examples

Relevant existing `ui/src/` components and `ui/examples/` that inspire or
validate the implementation (no polled-`/logs` adapter or transport-icon
example exists in the codebase — the patterns are adapted from the components
below).

### Existing `ui/src/` components (primary references)

- **`ui/src/components/ConnectionIcons.tsx`** — the component being rewritten.
  Validates the `Animated.loop(Animated.sequence(timing…))` blink technique
  at `BLINK_HALF_MS = 500` with `useNativeDriver: true`, and the per-state
  `accessibilityLabel` pattern. (Source of truth for the blink + a11y approach;
  `reanimated` is deliberately not used — see `ui/AGENTS.md`.)
- **`ui/src/hooks/use-log-streaming.ts`** — the batched-flush + bounded-buffer +
  drop-oldest-half backpressure strategy (`FLUSH_INTERVAL_MS = 50`,
  `MAX_LINES = 1000`, `PENDING_HIGH_WATER = 200`) reused verbatim for the HTTP
  poll adapter. Model for `start/stop/teardown` symmetry and generation-counter
  `startTokenRef` invalidation.
- **`ui/src/services/ble.ts` `subscribeLogStream` + `subscribeStatusTokens`** —
  the per-opcode BLE command shape and the free-form Status-token
  prefix-matching router that the command layer and the `SWITCHING:`/
  `SWITCH_FAILED:` mapping build on.
- **`ui/src/types/log-line.ts` `LogLineReassembler`** — still used by the BLE
  Log Stream path (which emits UTF-8 + trailing `\n`); NOT needed for the HTTP
  poll path (each `LogsPage.entries[i]` is already a whole `LogStreamEvent`
  JSON object), but reused conceptually to validate that the BLE and HTTP
  shapes are identical at the viewer.
- **`ui/src/utils/device-transport.ts` `applyDeviceTransport`** — the pure
  `TRANSPORT:<kind>` → `Device` mapper being extended with `'ble'`; the
  pattern to follow for the new `SWITCHING:`/`SWITCH_FAILED:` mappings.
- **`ui/src/services/http.ts` `fetchWithTimeout` + `withHttpRetries`** — the
  ≤500 ms-budgeted `fetch` helpers the new `listLogs` caller and the
  `http-log-poll.ts` poller reuse (no new fetch primitive needed).
- **`ui/src/components/WifiSetup.tsx`** — the largest current consumer of
  hard-coded BLE commands (`scanWifi`/`connectWifi`/`startAccessPoint`); the
  refactored call sites that move to `commands.dispatchCommand`.

### `ui/examples/` (BLE-focused, tangential)

- **`ui/examples/BLEColorSimulator/`** — a Swift BLE peripheral/server demo
  (`RandomColorBleServer`). Useful only as a BLE peripheral-shape reference; no
  HTTP poll, transport-switch, or icon patterns. Path: `ui/examples/BLEColorSimulator/`.
- **`ui/examples/BleRTKSample/`** — BLE sample; not directly applicable to
  transport parity but a secondary reference for BLE characteristic setup.
  Path: `ui/examples/BleRTKSample/`.
- **`ui/examples/expo-ble-scan-advertise-example/`** — Expo BLE
  scan/advertise example; reference for the existing `useBleScan` adapter
  shape (unchanged by this feature). Path:
  `ui/examples/expo-ble-scan-advertise-example/`.

> None of the bundled examples cover HTTP log polling, transport switching, or
> an animated single-transport icon. The implementation derives its HTTP poll
> adapter from the existing `fetchWithTimeout` + a simple `setInterval`-style
> cursor poller, and its icon state machine from the rewritten
> `ConnectionIcons.tsx`.