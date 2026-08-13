---
id: 2026-08-02-1830-52f27a19-core-affinity-split
title: Switchable BLE/Wi-Fi transport with command parity
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-08-02
---

# Feature: Switchable BLE/Wi-Fi transport with command parity

## 1. Summary

Today the app reaches the device over two independent transports — BLE (the
*Baby Control* GATT service) for command/status and HTTP for bulk and photo
retrieval — but they are **not peers**: several device-control actions exist
only over BLE (e.g. `SCAN_WIFI`, `CONNECT:`, `START_AP`, `HOTSPOT:`, `SLEEP`,
`CAPTURE`, `PING`, log streaming), and the app must hard-code which transport
to use for each action. This feature makes the two transports interchangeable
for control, so the app can drive the device transparently over whichever
transport is up.

Three coupled requirements:

1. **Command parity.** Every device-control action the app can perform over BLE
   has an equivalent over Wi-Fi (HTTP), and vice versa, with matching observable
   semantics. The app's command layer becomes transport-agnostic: it issues a
   command and consumes the same-shaped result regardless of the underlying
   radio.

2. **Switchable active transport.** The device designates one transport as the
   **active** control channel at a time (`ble` or `wifi`). The app can request a
   switch (BLE→Wi-Fi or Wi-Fi→BLE); the device brings the newly active transport
   fully up and demotes the other. Exactly one transport is active except during
   a short overlap window while the new one is being established.

3. **Core-0 co-location of the radio stacks.** The BLE stack and the Wi-Fi stack
   run co-located on the same CPU core (Core 0, the Arduino `loopTask`), so their
   software-coexistence timing is handled together; heavy / non-radio work
   (camera capture + storage writes, etc.) runs on the other core. This is a
   stated requirement on the device, not a negotiation point — the *mechanism*
   (task pinning, priorities, watchdog) belongs in `esp32_spec.md`.

### UI impact (user-visible)

- The app shows **exactly one transport icon at a time**: either the Wi-Fi icon
  or the Bluetooth icon — never both.
- During a transition the icon of the transport **being established blinks**
  until that transport is up and authoritative:
  - BLE→Wi-Fi: the **Wi-Fi icon blinks** until Wi-Fi is up, then the solid Wi-Fi
    icon is shown.
  - Wi-Fi→BLE: the **Bluetooth icon blinks** until the BLE link is established,
    then the solid Bluetooth icon is shown.
- Outside a transition the icon is solid and reflects the active transport.

The goal is a simple, predictable user model — *"the device talks to the app
over whichever radio is up; one icon tells you which"* — without the app
hard-coding transport-per-action.

## 2. Shared Contract (firmware ↔ app)

> Normative wire contract shared between the ESP32-S3 firmware and the Expo
> app. Exact on-wire strings, enums, HTTP paths and status codes live here and
> in `/contracts/ble/gatt-profile.yaml` + `/contracts/http/openapi.yaml`
> (both updated by `@feature` for this feature and linted with
> `yarn workspace iot-contracts run validate-all`). CPU-core / pin / priority
> details are NOT contract surface — they live in `esp32_spec.md`
> (see §2.6 Core-0 co-location). Existing BLE opcodes/tokens and HTTP
> endpoints are REUSED, not renamed; new ones are marked **(NEW)**.

### 2.1 Parity map (BLE ↔ HTTP)

Every BLE Command opcode has an HTTP method+path equivalent and every BLE
Status token has a JSON field/shape equivalent in an HTTP response, and vice
versa, so the app can issue any control action over whichever transport is
active and consume the same-shaped result. (Log access is pulled over HTTP via
`GET /logs` — see §2.4; it reuses the BLE `LogStreamEvent`
JSON shape.)

#### 2.1.1 Command parity (app → device)

| Action | BLE Command opcode | HTTP method + path | HTTP body / response |
|---|---|---|---|
| Scan Wi-Fi | `SCAN_WIFI` | `POST /wifi/scan` **(NEW)** | req empty; res 200 `WifiScanResult` |
| Connect to STA | `CONNECT:<ssid>:<password>` | `POST /wifi/connect` **(NEW)** | req `WifiConnectRequest`; res 200 `WifiConnectResult` / 400 `Error` / 503 `Error` |
| Start SoftAP | `START_AP` | `POST /wifi/ap` **(NEW)** | req empty; res 200 `WifiConnectResult` / 503 `Error` |
| Start Hotspot | `HOTSPOT:<ssid>,<password>` | `POST /wifi/hotspot` **(NEW)** | req `WifiConnectRequest`; res 200 `WifiConnectResult` / 400 `Error` / 503 `Error` |
| Transfer complete | `TRANSFER_COMPLETE` | implicit — end of `POST /upload` request body (unchanged) | res 200 `UploadResult` (unchanged) |
| Ping | `PING` | `GET /health` (unchanged) | res 200 `{"status": "ok"}` |
| Sleep | `SLEEP` | `POST /sleep` **(NEW)** | req empty; res 200 `SleepResult`; connection then closes |
| Status query | `STATUS` | `GET /status` (unchanged) | res 200 `DeviceStatus` (now `current_transport` may be `ble`) |
| Get provisioning pref | `GET_PREF` | `GET /prefs` **(NEW)** | res 200 `DevicePrefs` |
| Set provisioning pref | `SET_PREF:<value>` | `PUT /prefs` (unchanged) | req `DevicePrefs`; res 200 `DevicePrefs` |
| Capture photo | `CAPTURE` | `POST /capture` **(NEW)** | req empty; res 200 `CaptureResult` / 409 `Error` (in-flight) / 503 `Error` |
| Switch active transport | `SWITCH:<kind>` **(NEW)** | `POST /transport` **(NEW)** | req `TransportSwitchRequest`; res 200 `TransportSwitchResult` / 400 `Error` (bad kind) / 409 `Error` (`SWITCH_IN_PROGRESS` / `CAPTURE_IN_PROGRESS` / `UPLOAD_IN_PROGRESS`) / 503 `Error` (switch failed) |

`<kind>` ∈ `ble | wifi` for `SWITCH:` / `POST /transport` — the **target** of a
switch. This is a narrower vocabulary than the **reported** `TRANSPORT:<kind>`
transport kinds (see §2.2): a switch request targets one of the two
user-facing transports; the reported kind is the specific Wi-Fi mode or `ble`.

Parsing invariants **preserved** (see `/contracts/ble/gatt-profile.yaml`):
- `CONNECT:<ssid>:<password>` splits on the FIRST `:` only (passwords may
  contain `:`; SSIDs may not). Empty SSID ⇒ device treats as malformed and
  notifies `WIFI_FAILED` (no connect attempt) / HTTP 400.
- `HOTSPOT:<ssid>,<password>` splits on `,`. The comma-vs-colon inconsistency
  is NOT unified by this feature (see §7 follow-up).
- `SET_PREF:<value>`: unknown value rejected silently (no `PREF:` echo) / HTTP 400.
- `SWITCH:<kind>` parses on the FIRST `:` like the other prefixed opcodes;
  unknown `<kind>` ⇒ `SWITCH_FAILED:<kind>` (BLE) / 503 (HTTP) and the device
  STAYS on the current active transport.

#### 2.1.2 Status parity (device → app)

| BLE Status token | HTTP equivalent |
|---|---|
| `NETWORKS:<csv>` | `POST /wifi/scan` 200 `WifiScanResult.networks` (JSON array, no MTU truncation) |
| `CONNECTED:<mode>` then `WIFI_READY:<ip>` (success double-notify) | `POST /wifi/connect` `/wifi/ap` `/wifi/hotspot` 200 `WifiConnectResult {mode, ip}` |
| `WIFI_FAILED` | `POST /wifi/*` 503 `Error`; `GET /status` shows `mode: IDLE` |
| `PONG` | `GET /health` 200 `{"status": "ok"}` |
| `GOING_TO_SLEEP` | `POST /sleep` 200 `SleepResult` (then connection closes) |
| `TRANSPORT:<kind>` | `GET /status` 200 `DeviceStatus.current_transport` |
| `PREF:<value>` | `GET /prefs` 200 `DevicePrefs.provisioning_strategy`; `PUT /prefs` 200 echo |
| `PHOTO:<id>` | `POST /capture` 200 `CaptureResult.id` |
| `PHOTO_FAILED` | `POST /capture` 503 `Error` |
| `LOG_REFUSED_MTU:<mtu>` | BLE-only — no MTU over HTTP (logs pulled via `GET /logs`, not streamed); the BLE Log Stream notify is refused if the negotiated MTU < 256 |
| `LINK_READY` | BLE-only — signals a BLE central just connected to Baby Control (BLE-up confirmation, see §2.3) |
| `SWITCHING:<kind>` **(NEW)** | `POST /transport` 200 `TransportSwitchResult.state = "switching"` |
| `TRANSPORT:<kind>` (new active, end of switch) **(NEW behaviour** on existing token) | `GET /status` 200 `DeviceStatus.current_transport` after the switch |
| `SWITCH_FAILED:<kind>` **(NEW)** | `POST /transport` 503 `Error` (switch failed, device reverts to prior transport) / 409 `Error` (re-entrant switch rejected while a switch is in progress — the `<kind>` of the SECOND request) |

A Status token the app does not recognise MUST be ignored (preserved free-form
contract). Over HTTP, the app distinguishes a failed switch from an expected
transport teardown by the HTTP status code: a 503 on `POST /transport` is a
**failed** switch and the device STAYS on the prior transport (verifiable via
`GET /status`); a 409 is a **rejected re-entrant** switch (a switch was
already in progress — the in-flight switch is NOT aborted); a connection
close WITHOUT a 503 after a 200 `state: switching` is the **expected**
teardown when switching wifi→ble.

The table above covers the **synchronous** result of an HTTP command (the
response body of the matching `POST`/`GET`). The BLE Status characteristic is
ALSO a push channel for **asynchronous** and **device-initiated** events
(e.g. a short-button-press `PHOTO:<id>`, an unsolicited `GOING_TO_SLEEP`, the
`CONNECTED:`/`WIFI_READY:`/`LINK_READY`/`TRANSPORT:` tokens produced by a
`SWITCH:`). Over HTTP there is no push channel: the app **polls the existing
`GET /status`** and diffs consecutive polls to detect the durable state
changes, and polls `GET /logs` for logs — see §2.4. (One-shot non-stateful
tokens have no HTTP equivalent and stay BLE-only — §2.4.2.)

### 2.2 Active transport & transport kinds

The active control channel is reported via the EXISTING `TRANSPORT:<kind>` BLE
token and `current_transport` HTTP field — no parallel concept is introduced.
`<kind>` enumerates the specific link the device is using:

- `wifi_sta`, `wifi_ap`, `wifi_hotspot` — Wi-Fi in STA, SoftAP, or Hotspot mode.
- `ble` **(NEW)** — BLE is the active control channel (the Baby Control GATT
  service has a subscribed central). Added so the device can report
  "BLE-active" explicitly rather than conflating it with `idle`. `idle` now
  means "no transport currently established" (initial/transient).
- `idle` — no transport currently established (initial power-up state, or a
  transient gap during a switch before the new link comes up). NOT a stable UI
  state.
- `ethernet_reserved` (HTTP enum only) — RESERVED; firmware MUST NOT emit it
  (no PHY today). Untouched by this feature.

Active-transport mapping (normative, for the UI icon):

| Reported `<kind>` | Active transport (UI icon) |
|---|---|
| `wifi_sta` / `wifi_ap` / `wifi_hotspot` | **Wi-Fi** (solid Wi-Fi icon) |
| `ble` | **Bluetooth** (solid Bluetooth icon) |
| `idle` | none (transient; UI keeps the previous icon until a `ble`/`wifi_*` arrives) |

The BLE vocabulary comment in `contracts/ble/gatt-profile.yaml` and the
`DeviceStatus.current_transport` enum in `contracts/http/openapi.yaml` are both
extended with `ble`.

### 2.3 Transport switch & transition lifecycle

A transport switch is requested with `SWITCH:<kind>` (BLE) or `POST /transport`
(HTTP), where `<kind>` ∈ `ble | wifi`. The switch command has parity (defined
wire form on both transports); whether it is REACHABLE on a given transport
depends on whether that transport is up (see §2.5). Exactly one transport is
active except during a short overlap window while the new one is established.

States and wire signals (both directions):

```
                SWITCH:<kind> / POST /transport
  ACTIVE:<old> ─────────────────────────────────► SWITCHING:<kind>
       ▲                                                │
       │                                                │ new link up
       │  SWITCH_FAILED:<kind> + revert                 │ (wifi_* ready / BLE central)
       │ ◄─────────────── fail ──────────────┐          ▼
       │                                      │   ACTIVE:<new>
       └────────────── prior stays ───────────┘   (TRANSPORT:<kind>)
```

1. **Stable** — device reports `TRANSPORT:<old_kind>` (active = old).
2. **Switch requested** — app sends `SWITCH:<kind>` (BLE) or
   `POST /transport {transport: <kind>}` (HTTP).
   - Switching to the ALREADY-active transport is a **no-op**: device acks with
     `TRANSPORT:<old_kind>` directly (no `SWITCHING`, no state change); over
     HTTP responds 200 `TransportSwitchResult {transport, state: "active"}`.
3. **Switch acked** — device emits `SWITCHING:<kind>` (BLE) / responds 200
   `TransportSwitchResult {transport, state: "switching"}` (HTTP). UI starts
   blinking the icon of the transport being established.
4. **New link up** — the new link becomes authoritative, the device reports
   `TRANSPORT:<new>`, and the OLD transport is **fully torn down** (see §2.5):
   - **ble→wifi**: device brings Wi-Fi up using the existing flow, emitting the
     existing success double-notify `CONNECTED:<mode>` then `WIFI_READY:<ip>`
     (per `/contracts/ble/gatt-profile.yaml`), and finally `TRANSPORT:wifi_*`.
     The BLE stack is then fully torn down, so the BLE central is disconnected —
     the app MUST treat that disconnect as the **expected** end of the BLE
     session (analogous to the `GOING_TO_SLEEP` end-of-session signal), NOT as
     an error. UI shows a solid Wi-Fi icon; the command layer switches to HTTP.
     **GATT race (normative):** on Android/iOS the BLE disconnect MAY arrive
     before the `TRANSPORT:wifi_*` notify is fully acknowledged at the GATT
     layer. While the client is in `SWITCHING:wifi`, it MUST NOT treat a sudden
     BLE disconnection as a link-loss error; it is an **expected transition
     event** and the client MUST keep waiting for `http://baby.local` (or the
     device IP from `WIFI_READY:<ip>`) to become reachable over HTTP.
   - **wifi→ble**: device tears down Wi-Fi (the HTTP server goes away) and the
     app's BLE central connects; the BLE-up confirmation signal is the EXISTING
     `LINK_READY` token on the Status characteristic — reused because it
     already means "a BLE central just connected to Baby Control" — followed by
     `TRANSPORT:ble`. UI shows a solid Bluetooth icon.
5. **Failure** — if the new link cannot be established, device emits
   `SWITCH_FAILED:<kind>` (BLE) / responds 503 `Error` (HTTP) and **reverts to
   the prior active transport**, reporting it again via `TRANSPORT:<old_kind>`
   (BLE) / `GET /status` still shows `current_transport = <old_kind>` (HTTP).
   UI stops blinking and returns to the prior solid icon (no stuck-blink state).

During the overlap window both radios may be momentarily up; the device MUST
report `TRANSPORT:<new>` only after the new link is fully authoritative and the
old one is being demoted. The app uses `TRANSPORT:<kind>` as the single source
of truth, not the presence of either radio.

`SWITCH:<kind>` is a valid command and resets the inactivity timer, consistent
with every other opcode (it is user-initiated activity).

#### 2.3.1 Switch semantics (normative, resolved R1)

- **Credential source for `SWITCH:wifi`** — the device reuses the **stored NVS
  Wi-Fi credentials** (the last successfully connected STA SSID/password) to
  bring Wi-Fi up; the `SWITCH:wifi` request itself carries NO credentials (it
  is argument-less like the BLE opcode `<kind>=wifi`). If no credentials are
  stored, the device emits `SWITCH_FAILED:wifi` (BLE) / 503 `Error` (HTTP) and
  STAYS on BLE. To provision fresh credentials the app uses
  `CONNECT:<ssid>:<password>` / `POST /wifi/connect` (which is itself a switch
  to Wi-Fi once it succeeds).
- **Bounded wait for `SWITCH:ble`** — after `SWITCH:ble` the device
  re-advertises BLE and waits a bounded time (≤ 30 s; the exact constant lives
  in `esp32_spec.md`) for a BLE central to connect and report `LINK_READY`. On
  timeout it REVERTS to Wi-Fi: emits `SWITCH_FAILED:ble` (BLE) / 503 (HTTP) and
  re-reports `TRANSPORT:wifi_*`. The app's client-side switch timeout MUST be
  ≥ this bounded wait.
- **Revert-to-Wi-Fi failure (emergency recovery)** — if reverting to Wi-Fi after
  a BLE connection timeout also fails (e.g. STA AP unreachable / router powered
  off), the device MUST NOT loop forever on STA reconnect without a reachable
  transport for the app. After **3 failed STA reconnect attempts** it MUST fall
  back to either `START_AP` (SoftAP → `TRANSPORT:wifi_ap`) or re-advertise BLE
  (`TRANSPORT:ble`) as emergency recovery. SoftAP-vs-BLE preference and the
  exact attempt timing live in `esp32_spec.md`.
- **Re-entrancy** — a second `SWITCH:<kind>` / `POST /transport` arriving while
  the device is mid-`SWITCHING:` is REJECTED without aborting the in-flight
  switch: BLE emits `SWITCH_FAILED:<kind>` (the kind of the SECOND request);
  HTTP responds **409** `Error` (`{ "error": "SWITCH_IN_PROGRESS" }`). The
  no-op case (target == currently active) is NOT a re-entrant case and is still
  answered with `TRANSPORT:<active>` / 200 `state:"active"`.
- **Reject during in-flight work (Lock / Busy)** — a `SWITCH:<kind>` /
  `POST /transport` arriving while a capture or an upload is in flight is
  REJECTED; the in-flight operation is NOT aborted (the active transport is
  unchanged, no `SWITCHING:` is emitted): BLE emits
  `SWITCH_FAILED:<kind>`; HTTP responds **409** `Error` with a distinguishable
  UPPER_SNAKE_CASE `error` string (`{ "error": "CAPTURE_IN_PROGRESS" }` or
  `{ "error": "UPLOAD_IN_PROGRESS" }`). Once the in-flight operation completes,
  the app MAY retry the switch. (A switch is itself not an in-flight operation.)
- **`SWITCH_FAILED:ble` observability** — a transport switch is issued over the
  CURRENTLY ACTIVE transport (§2.5). Because the inactive radio is fully torn
  down (§2.5), `SWITCH:ble` is issued over HTTP when Wi-Fi is active, and the
  failure surfaces as **503 on that `POST /transport` request** (the device does
  NOT need to tear Wi-Fi down until the new BLE link is confirmed). `SWITCH:wifi`
  is issued over BLE when BLE is active, and its failure is the BLE
  `SWITCH_FAILED:wifi` token. The BLE `SWITCH_FAILED:<kind>` token thus applies
  to BLE-issued switches; HTTP-issued switch failures surface via the HTTP
  status code (503 true failure / revert, 400 bad kind, 409 busy).

### 2.4 Async over HTTP: logs polled, status polled

Over Wi-Fi the device has no push channel to the app, so the app **polls** the
existing HTTP endpoints — no streaming, no new dependency, just plain `fetch`.
Two things the app keeps up to date over Wi-Fi:

#### 2.4.1 Logs — `GET /logs?since=<ms>&limit=<n>`

The polled log channel (parity surface for the BLE Log Stream push path).
Returns a bounded JSON page (`LogsPage`) of `LogStreamEvent` entries whose
`time` (device uptime ms) is `>= since`, oldest-first, with `next_since` and
`truncated` for paging. The `LogStreamEvent` JSON is byte-for-byte identical to
the BLE Log Stream notify payload
(`{"level":...,"tag":...,"msg":...,"time":...,"v":0}`), so the app's log viewer
consumes both transports with the same data shape.

- Push-via-BLE is unchanged: Log Control `START`/`STOP` (opcodes 0x01/0x00)
  and the Log Stream notify characteristic stay BLE-only on the control side.
- No MTU and no `LOG_REFUSED_MTU:<mtu>` over HTTP — the poll starts
  unconditionally.
- The poll snapshots the SAME BLE log ring buffer the BLE Log Stream reads; a
  poll MAY run concurrently with an active BLE Log Stream. Synchronization and
  the drop/bounds policy are owned by `esp32_spec.md`.

#### 2.4.2 Status — `GET /status` polled (R3)

For device→app **notifications** the app polls the **existing** `GET /status`
endpoint (already in `/contracts/http/openapi.yaml`, returns `DeviceStatus`
with `mode`, `current_transport`, `ip`, `ssid`, `rssi`, `storage_free`,
`provisioning_strategy`). The app **diffs consecutive polls** to detect the
state changes that over BLE arrive as Status tokens — e.g. a
`current_transport` change mirrors the `TRANSPORT:<kind>` token, a `mode`/`ip`
change mirrors `CONNECTED:<mode>`/`WIFI_READY:<ip>`, an unreachable `/status`
(the poll fails / times out) mirrors `GOING_TO_SLEEP` / the ble→wifi expected
BLE disconnect. No new endpoint, schema, or device-side ring buffer is added
for status.

- **Scope of parity over Wi-Fi** — `GET /status` reflects **durable device
  state**. It therefore covers the transport-switch lifecycle (the §2.3
  transition is observed by watching `current_transport` move `ble → wifi_*`
  or `wifi_* → ble`) and connectivity changes. It does **NOT** carry
  **one-shot, non-stateful tokens** that have no durable representation —
  e.g. `PONG`, `LINK_READY`, `LOG_REFUSED_MTU:<mtu>`, the `PHOTO:<id>` /
  `PHOTO_FAILED` result of a **short button press** (no central subscribed),
  or `GOING_TO_SLEEP` as a discrete event (its durable effect is "device
  unreachable", which the poll failure itself signals). Those one-shots are
  **BLE-only** in this feature; over Wi-Fi the app observes their durable
  consequence via `/status` (or via the synchronous response of the HTTP
  command that produced them — e.g. `POST /capture` → `CaptureResult` ⇄
  `PHOTO:<id>`). Broadening Wi-Fi-side capture notification is tracked as
  follow-up (§7).
- A `SWITCH` issued over HTTP (`POST /transport`) returns the synchronous
  `TransportSwitchResult {transport, state}`; the **asynchronous** completion
  of the switch (the new transport actually coming up) is observed by the app
  polling `GET /status` until `current_transport` reflects the target, while
  the device-side transition still follows the §2.3 token sequence on the BLE
  side (when a BLE central is connected). The blink state machine is driven by
  whichever transport is active: `SWITCHING` over BLE vs `POST /transport`
  200 `state:"switching"` over HTTP, both resolved by the matching
  `current_transport` change.
- While BLE is the active transport the HTTP server is down (§2.5), so
  `/status` and `/logs` are NOT reachable — the app reads both channels over
  BLE instead.
- Cadence: the app polls `/status` and `/logs` while on Wi-Fi; the poll
  intervals (and any backoff) are owned by `ui_spec.md` and do not affect the
  contract.

### 2.5 Inactive radio policy (observable contract)

The **inactive radio stack is fully torn down** (HITL-confirmed R2). The
*mechanism* (which IDF/Arduino calls flush the stack, power draw, NVS state
retention) is owned by `esp32_spec.md`; the **observable contract** is:

- Exactly one transport stack is up at a time (outside the short overlap
  window in §2.3). The inactive stack is NOT idle/kept-up — it is torn down,
  so its command surface is unreachable.
- While **BLE** is active, the HTTP server is down → the §2.1 HTTP endpoints
  are NOT reachable. The app uses BLE. A `SWITCH:wifi` (over BLE) brings HTTP
  up BEFORE the device reports `TRANSPORT:wifi_*` — i.e. `TRANSPORT:wifi_*` is
  the contract guarantee that HTTP parity commands are now reachable. After
  `TRANSPORT:wifi_*` the BLE stack is torn down and the BLE central is
  disconnected (expected, per §2.3 step 4).
- While **Wi-Fi** is active, the BLE GATT server is down → no BLE central is
  connected and BLE commands are NOT reachable. The app uses HTTP. A
  `SWITCH:ble` (over HTTP, `POST /transport`) tears Wi-Fi down, re-advertises
  BLE, and waits (bounded, §2.3.1) for a central to connect → `LINK_READY`
  then `TRANSPORT:ble`.
- **No command is reachable on the inactive transport** — including a switch.
  The app's rule: issue a switch over the currently-active transport; after
  `TRANSPORT:<new>` arrives (and, for ble→wifi, the BLE central disconnects),
  issue subsequent commands over the newly active transport.

### 2.6 Core-0 co-location (stated device requirement, not wire contract)

The BLE and Wi-Fi radio stacks run co-located on Core 0 (the Arduino
`loopTask`); heavy / non-radio work (camera capture + storage writes) runs on
the other core. This is a stated device requirement from §1, NOT a wire
contract surface — task pinning, priorities, and watchdog belong in
`esp32_spec.md`. The contract only requires the observable consequence: the
device MUST be able to run both radio stacks concurrently during the switch
overlap window (§2.3) without dropping the active control channel.

### 2.7 Transport / Hardware / Data (summary)

- **Hardware**: existing ESP32-S3 BLE and Wi-Fi radios; no new hardware; no
  new GATT characteristic required (the switch reuses the existing Command and
  Status characteristics of the Baby Control service).
- **Protocols**: BLE GATT (Baby Control service) and HTTP, carrying the same
  control command set; bidirectional on both; device→app log streaming on both.
- **Cadence**: commands on-demand; status tokens on-change; switch on-demand.
- **Data schemas**: defined normatively above and reflected in
  `/contracts/ble/gatt-profile.yaml` and `/contracts/http/openapi.yaml`.
- **Behavior**: the app's command layer dispatches any control action over
  whichever transport is currently active, transparently; the device honours a
  control command arriving on either transport identically; a failed switch
  reverts to the prior active transport and surfaces a failure status;
  malformed commands are ignored/logged as today.

## 3. Verdict
- **ESP32**: Feasible — see `esp32_spec.md` (`status: agreed`, `objection_count: 0`).
- **UI**: Feasible — see `ui_spec.md` (`status: agreed`, `objection_count: 0`).
- **Shared contract**: Validated by `@main` after R1, R2 (HITL), and R3
  (revised). Both domain specs are `agreed` with `objection_count: 0`.
  R1: polled `GET /logs`, `SWITCH:wifi` NVS creds, `SWITCH:ble` bounded wait +
  revert, switch re-entrancy (409), `SWITCH_FAILED:ble` observability. R2:
  full inactive-radio teardown, Lock/Busy rejection mid-capture/upload,
  inactivity-timer reset. R3: over Wi-Fi the app polls the existing
  `GET /status` and diffs consecutive polls (no new endpoint, no device-side
  ring buffer); one-shot non-stateful tokens stay BLE-only.

## 4. Acceptance Criteria
- [ ] Every BLE control command has an HTTP equivalent with matching observable
      semantics, and every HTTP control endpoint has a BLE equivalent.
- [ ] The app can issue any control action over whichever transport is active,
      without per-action transport hard-coding.
- [ ] The app can request a transport switch BLE→Wi-Fi and Wi-Fi→BLE on both
      transports (the switch command itself has parity).
- [ ] After a successful switch, exactly one transport is active and the device
      reports it via the existing transport indicator (`TRANSPORT:<kind>` /
      `current_transport`).
- [ ] A failed switch reverts to the prior active transport and the app learns
      the failure (no stuck blinking state).
- [ ] If a `SWITCH:ble` timeout revert cannot rejoin STA (AP unreachable), after
      3 failed reconnect attempts the device falls back to SoftAP (`START_AP`)
      or re-advertises BLE — it MUST NOT loop forever without a reachable
      transport.
- [ ] The UI shows exactly one transport icon at a time; during a transition the
      icon of the transport being established blinks until it is up, then turns
      solid for the now-active transport.
- [ ] BLE→Wi-Fi: the Wi-Fi icon blinks until Wi-Fi is up, then a solid Wi-Fi icon
      is shown.
- [ ] Wi-Fi→BLE: the Bluetooth icon blinks until the BLE link is up, then a solid
      Bluetooth icon is shown.
- [ ] The BLE and Wi-Fi stacks run co-located on Core 0; camera/storage and
      other heavy work run on the other core (validated in `esp32_spec.md`).
- [ ] Existing device behavior not touched by this feature is unchanged
      (provisioning, photo capture + HTTP preview, log streaming, deep-sleep).
- [ ] The inactive transport is fully torn down: while BLE is active the HTTP
      endpoints are unreachable, and while Wi-Fi is active no BLE central is
      connected / BLE commands are unreachable.
- [ ] A successful `ble→wifi` switch disconnects the BLE central after
      `TRANSPORT:wifi_*`; the app treats it as the expected end of the BLE
      session and switches its command layer to HTTP.
- [ ] During `SWITCHING:wifi`, a sudden BLE disconnect (GATT race before
      `TRANSPORT:wifi_*` is fully ACKed) is NOT treated as link loss — the
      client keeps waiting for `http://baby.local` (or `WIFI_READY:<ip>`) over
      HTTP.
- [ ] A `SWITCH:` / `POST /transport` arriving while a capture or upload is in
      flight is rejected (BLE `SWITCH_FAILED:<kind>` / HTTP 409) without
      aborting the in-flight work; the active transport is unchanged.
- [ ] `SWITCH:<kind>` resets the device inactivity timer like other opcodes.
- [ ] Over Wi-Fi the app polls the existing `GET /status` (plain `fetch`, no
      new endpoint/streaming/dependency) and diffs consecutive polls to detect
      durable device state changes (transport, mode, ip), with the same
      semantics as the matching BLE Status tokens; one-shot non-stateful tokens
      stay BLE-only.
- [ ] Contracts lint clean: `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- ~~Should the inactive radio be fully torn down or kept idle?~~ (resolved R2 —
  see §6: fully torn down; the inactive transport carries NO commands.)
- ~~How are logs delivered over HTTP?~~
  (resolved R1 — see §6)
- ~~Is a switch allowed mid-capture / mid-upload?~~ (resolved R2 — see §6:
  rejected as Lock/Busy — `SWITCH_FAILED` (BLE) / 409 (HTTP), in-flight work
  not aborted.)
- ~~Does the transport-switch command reset the inactivity timer?~~ (resolved
  R2 — see §6: yes, like every other opcode.)
- **(§2.2) Initial power-up icon.** (resolved R1 — see §6: solid Bluetooth on
  pair-success until the first non-`idle` `TRANSPORT:<kind>` arrives; a BLE
  central connect precedes the first status report.)
- **(§2.3) Switch re-entrancy.** (resolved R1 — see §6)
- **(§2.4) Log delivery over HTTP.** (resolved R1 — see §6: logs are polled
  via `GET /logs`, not pushed; the BLE ring-buffer drop policy stays owned by
  `esp32_spec.md`.)
- **(§2.4) Concurrent log readers.** (resolved R1 — see §6; an HTTP `GET /logs`
  poll MAY run concurrently with an active BLE Log Stream; synchronization owned
  by the device / `esp32_spec.md`.)

## 6. Negotiation resolutions
*(filled by `@main` as objections are resolved during negotiate-feature)*

### Round 1 (R1)

1. **HTTP logs: polled** (`@ui` O1, `@esp32` #4) — logs are pulled via
   `GET /logs?since&limit` returning a bounded `LogsPage` of `LogStreamEvent`
   (`/contracts/http/openapi.yaml`). Push-via-BLE Log Control/Log Stream is
   unchanged. Works RN-native via plain `fetch`,
   no new dependency; reuses the BLE log ring buffer as a snapshot source.
2. **`SWITCH:wifi` credential source** (`@esp32` #1) — reuses stored NVS STA
   creds; none stored ⇒ `SWITCH_FAILED:wifi` / 503, stay on BLE.
3. **`SWITCH:ble` bounded wait + revert** (`@esp32` #2) — bounded wait ≤ 30 s
   (constant in `esp32_spec.md`) for `LINK_READY`; timeout ⇒ `SWITCH_FAILED:ble`
   / 503, revert to Wi-Fi. If the STA revert itself fails (AP unreachable),
   after 3 failed STA reconnect attempts the device MUST fall back to
   `START_AP` (SoftAP) or re-advertise BLE as emergency recovery (§2.3.1).
4. **Switch re-entrancy** (`@esp32` #3) — reject a second switch mid-`SWITCHING:`
   with `SWITCH_FAILED:<kind>` (BLE) / 409 `Error` (HTTP); in-flight switch
   completes.
5. **`SWITCH_FAILED:ble` observability** (`@esp32` #4) — `SWITCH:ble` is issued
   over the active transport (HTTP when Wi-Fi active); failure is the HTTP 503
   on that request (Wi-Fi not torn down until BLE confirmed). BLE token applies
   to BLE-issued switches.
6. **Cold-start icon** (`@ui`) — solid Bluetooth on pair-success until the first
   non-`idle` `TRANSPORT:<kind>` arrives (BLE central connect precedes the first
   status report).

### Round 2 (R2, HITL)

1. **Inactive radio is fully torn down** — the inactive radio stack is fully
   torn down (NOT kept idle). Observable consequence: the inactive transport
   carries NO commands — including a switch; `SWITCH:<kind>` is issued over the
   currently-active transport only (§2.5 rewritten). A successful `ble→wifi`
   switch tears BLE down after `TRANSPORT:wifi_*` → the BLE central is
   disconnected and the app MUST treat that as the expected end of the BLE
   session (§2.3 step 4). If the disconnect arrives during `SWITCHING:wifi`
   before `TRANSPORT:wifi_*` is GATT-ACKed, it is still an expected transition
   (not link loss) while the client waits for `http://baby.local`. Replaces
   the R1 §2.3.1 "`SWITCH:ble` over BLE completes immediately" branch (now
   impossible — BLE is down when Wi-Fi is active).
2. **Switch rejected during in-flight work (Lock/Busy)** — a `SWITCH:` /
   `POST /transport` arriving while a capture OR an upload is in flight is
   rejected: BLE `SWITCH_FAILED:<kind>` / HTTP **409** with a distinguishable
   `error` (`"CAPTURE_IN_PROGRESS"` / `"UPLOAD_IN_PROGRESS"`); the in-flight
   operation is NOT aborted; the active transport is unchanged; no
   `SWITCHING:` is emitted. Retriable once the operation completes. (Aligns
   the in-progress class with the existing `SWITCH_IN_PROGRESS` 409.)
3. **Inactivity timer reset on `SWITCH`** — confirmed: `SWITCH:<kind>` resets
   the device inactivity timer like every other valid opcode (already stated
   in §2.3).

### Round 3 (R3, async over HTTP)

1. **Notifications over Wi-Fi: poll `GET /status`, no new endpoint** — over
   Wi-Fi there is no push channel. The app polls the **existing** `GET /status`
   and diffs consecutive polls to detect durable state changes (a
   `current_transport` change ⇒ `TRANSPORT:<kind>`; `mode`/`ip` change ⇒
   `CONNECTED:`/`WIFI_READY:`; `GET /status` unreachable ⇒ `GOING_TO_SLEEP` /
   the expected ble→wifi BLE disconnect). Logs continue to use the polled
   `GET /logs` (R1). **One-shot, non-stateful tokens** (`PONG`, `LINK_READY`,
   `LOG_REFUSED_MTU:<mtu>`, a **short-button-press** `PHOTO:<id>` /
   `PHOTO_FAILED` with no central subscribed) have no durable representation
   and stay **BLE-only** in this feature; over Wi-Fi the app observes their
   durable consequence via `/status` or via the synchronous response of the
   HTTP command that produced them. No new endpoint, schema, or device-side
   ring buffer. Plain `fetch`, no streaming, no new dependency. Broadening
   Wi-Fi-side capture notification is tracked as follow-up (§7).

## 7. Notes / Follow-up
- **Superseded in part (2026-08-11):** the app-side "transport-agnostic
  command parity" ambition (§2.1 app behavior, §2.4 status/log polling as a
  parity surface) is superseded by
  `features/2026-08-11-0946-f08b2ddd-exclusive-energy-modes` — an explicit
  Low/High energy mode split. The firmware switch machinery (§2.3, §2.5)
  committed by this feature is reused as-is; the §2.5 inactive-radio
  teardown is broadened there from "on explicit SWITCH only" to "on every
  Wi-Fi bring-up".
- Unauthenticated open Baby Control service remains **accepted for this
  feature**, tracked as follow-up alongside the existing "BLE encryption /
  bonding" item in prior features. Adding HTTP command parity widens the surface
  to anyone with LAN reachability — `@esp32`/`@ui` should flag if this needs a
  mitigation in-scope.
- The existing `HOTSPOT:` vs `CONNECT:` separator inconsistency (comma vs
  colon) is **not** unified by this feature; parity should preserve the current
  on-wire shapes rather than rename them (renames are follow-up).