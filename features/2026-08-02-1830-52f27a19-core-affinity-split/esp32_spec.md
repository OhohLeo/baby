---
spec: esp32
status: agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

The three coupled requirements in `feature.md` §1 are **device-side feasible on the
ESP32-S3 (WROOM-32 module, 512 KB SRAM, dual-core)** with **no open objections**.
All four round-1 objections are resolved (see §3), the three round-2 (R2) HITL
resolutions are folded in (§1 item 2 / §4.3), and the **revised round-3 (R3)**
resolution is folded in: over Wi-Fi the app **polls the EXISTING `GET /status`**
endpoint and diffs consecutive polls to receive durable device→app state changes —
**NO new endpoint, NO `StatusEvent`/`EventsPage` schema, NO device-side event ring
buffer**. R3 adds nothing to the device-side ring-buffer surface; its only
device-side consequence is a consistency guarantee on the EXISTING `GET /status`
handler (§4.4.2). None of the requirements breach the ≤512 KB RAM-per-feature
budget, the ≤100 mA continuous-draw ceiling, or the ESP32-WROOM-32 hardware
compatibility constraint.

### Requirement 1 — Command parity (BLE ↔ HTTP) — FEASIBLE
- `httpServer` exposes `start()`/`stop()`/`isRunning()`/`handleClient()`
  plus an `ActivityCallback` hook; it already runs on the Arduino `loopTask` on
  Core 0 (`loop()` calls `httpServer::handleClient()` each tick). Adding the new
  control endpoints (`POST /wifi/scan`, `/wifi/connect`, `/wifi/ap`,
  `/wifi/hotspot`, `/sleep`, `/capture`, `/transport`, `GET /prefs`,
  `GET /logs`) is a route-registration exercise — each handler is a small
  function bound to a URI; ESP-IDF `httpd` route entries cost ~120 B each
  (`httpd_uri_t`), so the route addition is <1.5 KB static `.rodata`.
- **Heap risk — LOW.** The HTTP server already services the existing routes
  (`/health`, `/revisions`, `/status`, `/prefs` PUT, `/upload`, `/photos/{id}`).
  ESP-IDF `httpd` opens up to `max_open_sockets` sessions concurrently; the
  default is 7 (overridable via `httpd_config_t`). Each session holds one LWIP
  TCP PCB (~1.4 KB RX + ~1.6 KB TX buffers, ~3 KB worst case). With the R1
  **polled** `GET /logs` design (no long-lived SSE socket), the steady-state
  heap footprint drops vs. the dropped SSE plan: a poll holds its socket only
  for the request duration, then closes — freeing ~3 KB of LWIP PCB that the
  SSE design kept live for the stream's lifetime. Worst case 2 concurrent
  command sockets × ~3 KB = ~6 KB heap — well inside the 512 KB per-feature
  budget.
- **Polled logs — MANAGEABLE.** `GET /logs?since&limit` snapshots the SAME BLE
  log ring buffer the BLE Log Stream reads; synchronization and the drop/bounds
  policy are owned here in §4.4. The ring is drop-oldest on overflow (existing
  BLE behaviour); the poll reads whatever is currently in the ring at snapshot
  time. There is no slow-consumer backpressure case over polled HTTP (a wedged
  poll simply returns a stale page; the next poll catches up or sees drops
  reflected in the ring being shorter — drops are logged as a WARNING via the
  existing `droppedLines` counter).
- **Async over Wi-Fi — polled `GET /status`, no new endpoint (revised R3).**
  Over Wi-Fi the device has no push channel. Per the revised R3, the app polls
  the **existing** `GET /status` endpoint (already in `/contracts/http/openapi.yaml`,
  returning `DeviceStatus` with `mode`/`current_transport`/`ip`/`ssid`/`rssi`/
  `storage_free`/`provisioning_strategy`) and **diffs consecutive polls** to
  observe durable device state changes: a `current_transport` change mirrors the
  BLE `TRANSPORT:<kind>` token; a `mode`/`ip` change mirrors `CONNECTED:<mode>`/
  `WIFI_READY:<ip>`; an unreachable `/status` (poll fails / times out) mirrors
  `GOING_TO_SLEEP` / the ble→wifi expected BLE disconnect. R3 adds **NO** new
  endpoint, NO `StatusEvent`/`EventsPage` schema, NO device-side event ring
  buffer — confirmed `GET /events`, `StatusEvent`, and `EventsPage` are ABSENT
  from `/contracts/http/openapi.yaml`. The only device-side consequence of R3
  is a consistency guarantee on the EXISTING `GET /status` handler — see
  §4.4.2. **One-shot, non-stateful tokens stay BLE-only** (feature.md §2.4.2 /
  §6 R3 item 1): `PONG`, `LINK_READY`, `LOG_REFUSED_MTU:<mtu>`, a short-button-
  press `PHOTO:<id>`/`PHOTO_FAILED` with no subscribed central, and
  `GOING_TO_SLEEP` as a discrete event. The device does NOT try to surface
  these over HTTP; the app observes their durable consequence via `/status`
  (or the HTTP command's synchronous response — e.g. `POST /capture` →
  `CaptureResult` ⇄ `PHOTO:<id>`). This is accepted; broadening Wi-Fi-side
  capture notification is tracked as follow-up (§7 / feature.md §7).
- **NimBLE ↔ Wi-Fi coexistence under an added control surface — ALREADY
  TUNED.** `Config.h` already pins `BLE_WIFI_COEX_CONN_INTERVAL_MIN/MAX = 80/160`
  (100–200 ms), `BLE_WIFI_COEX_LATENCY = 4`, `BLE_CONN_SUPERVISION_TIMEOUT =
  400`, and `BLE_NETWORKS_NOTIFY_GAP_MS = 250` + `BLE_NETWORKS_NOTIFY_ATTEMPTS =
  3`. The WIP applies these via `bleConnectivity::onWifiUp()`/`onWifiDown()` and
  `wifiManager::preferBleCoex()`/`restoreCoex()`; the added HTTP control routes
  reuse the same coexistence path.

### Requirement 2 — Switchable active transport — FEASIBLE
- **Full inactive-radio teardown (R2 #1, both directions).** Per the rewritten
  `feature.md` §2.5, the inactive radio stack is fully torn down — NOT kept
  idle — so the inactive transport carries NO commands.
  - **`SWITCH:wifi` (ble→wifi)**: after the device reports
    `TRANSPORT:wifi_*` it fully tears BLE DOWN — `bleConnectivity::stopAdver-
    tising()` + drop any connected central + `bleLogStreaming::stop()` +
    `NimBLEDevice::deinit(true)` (the same NimBLE call already used in
    `shutdownRadiosAndDeepSleep()` at `main.cpp:1095`). The BLE central is
    disconnected; the app treats that disconnect as the expected end-of-BLE-
    session (analogous to `GOING_TO_SLEEP`). The `s_activeKind` is reported
    BEFORE the teardown so the contract guarantee "`TRANSPORT:wifi_*` ⇒ HTTP
    parity now reachable" is observed; the BLE teardown happens after.
    Verified device-feasible: `NimBLEDevice::deinit(true)` is the existing
    deep-sleep teardown path; requiring it on a non-sleeping path is a
    sequencing change, not a new API. The GATT server is rebuilt lazily by a
    later `bleConnectivity::init()` (after `s_initialized` is reset by the
    teardown) on a wifi→ble switch — see §4.3 for the
    `teardownBleStack()` / `init()` reset pair.
  - **`SWITCH:ble` (wifi→ble)**: after `TRANSPORT:ble` the device fully
    tears Wi-Fi DOWN — `httpServer::stop()` + `mdnsManager::stop()` +
    `wifiManager::disconnect()`. The HTTP endpoints (including polled
    `GET /logs`) are unreachable while BLE is active — a device guarantee,
    not a "not required". (This direction was already the R1 plan; R2 just
    confirms it.)
- **`SWITCH:wifi` credential source (R1 #1)** unchanged: reuses stored NVS
  Wi-Fi STA creds; none stored ⇒ `SWITCH_FAILED:wifi` (BLE) / 503 (HTTP),
  stay on BLE. Provisioning is via `CONNECT:<ssid>:<password>` (BLE) /
  `POST /wifi/connect` (HTTP), which is itself a switch to Wi-Fi once it
  succeeds. Verified device-feasible: `WifiManager` already loads NVS creds.
- **`SWITCH:ble` bounded wait (R1 #2)** unchanged: device re-advertises BLE
  (rebuilding the stack after the previous full teardown) and waits ≤ 30 s
  for `LINK_READY`; on timeout reverts to Wi-Fi. `BLE_SWITCH_WAIT_LINK_READY_MS
  = 30000` is kept (the bounded wait is still needed because `SWITCH:ble`
  over HTTP requires the app's BLE central to (re-)connect after the stack
  rebuild). See §4.3.
- **`SWITCH:ble` issued over BLE when Wi-Fi active is NOT a path** (R2
  deletes it): because BLE is fully torn down while Wi-Fi is active, no BLE
  command — including `SWITCH:ble` — is reachable. `SWITCH:ble` is issued
  over HTTP only. The previously documented "completes immediately with
  `TRANSPORT:ble`" branch is removed from this spec (it was a corollary of
  the now-removed "BLE idle keep-up" mechanism).
- **`LINK_READY` is the correct BLE-up signal.** Verified against
  `BleConnectivity.cpp`: `StatusCharCallbacks::onSubscribe` flips
  `s_statusSubscribed` on a CCCD enable and calls
  `bleConnectivity::emitLinkReady()`, which writes the `LINK_READY` token to
  the Status characteristic. So `LINK_READY` literally means *"a BLE central
  just enabled notifications on the Status characteristic of the Baby Control
  service"* — exactly the §2.3 wifi→ble confirmation semantics. The contract's
  reuse is correct.
- **`SWITCH_FAILED:<kind>` revert path** is feasible: device preserves the
  prior active-transport state in a new `activeTransport` enum (see §4), and on
  a failure re-emits `TRANSPORT:<old_kind>` (BLE) / keeps
  `current_transport=<old_kind>` (HTTP). The 503 on `POST /transport` is
  reserved for this true-switch-failure-and-revert path (Wi-Fi couldn't come
  up; `LINK_READY` timeout; bad NVS creds for `SWITCH:wifi`).
- **Re-entrancy** (R1 #3): a second `SWITCH:<kind>` / `POST /transport`
  arriving mid-`SWITCHING:` is rejected with `SWITCH_FAILED:<kind>` (BLE) /
  409 `{"error": "SWITCH_IN_PROGRESS"}` (HTTP); the in-flight switch
  completes. Verified the 409 is present in `openapi.yaml` `POST /transport`.
  Device-feasible: a single `s_pendingSwitch` guard rejects the second request.
- **In-flight-work rejection = 409 (R2 #2, Lock/Busy).** A `SWITCH:` /
  `POST /transport` arriving while a **capture** is in flight
  (`s_captureInFlight`) is rejected — BLE `SWITCH_FAILED:<kind>` / HTTP
  **409** `{"error": "CAPTURE_IN_PROGRESS"}` (changed from R1's 503). The
  in-flight capture is NOT aborted; the active transport is unchanged; no
  `SWITCHING:` is emitted. The same rejection applies while an HTTP
  `POST /upload` is in flight (`POST /upload` runs on the httpd worker and
  gates the active transport through the same `s_uploadInFlight` guard) —
  BLE `SWITCH_FAILED:<kind>` / HTTP 409 `{"error": "UPLOAD_IN_PROGRESS"}`,
  in-flight upload NOT aborted, active transport unchanged. Verified the
  409 + distinguishable `error` strings are present in `openapi.yaml`
  `POST /transport` (lines 505–518). Device-feasible: a single
  `s_captureInFlight || s_uploadInFlight` guard rejects the request before
  `s_pendingSwitch` is set; no transport change. The HTTP 503 is no longer
  used for the in-flight cases — it is reserved exclusively for a true
  switch failure that ended in revert.

### Requirement 3 — Core-0 co-location — ALREADY SATISFIED BY THE WIP
The uncommitted working-tree state on this branch **already implements**
Core-0 co-location. Confirmed by reading `esp32-s3/src/main.cpp` and
`esp32-s3/include/Config.h`:

- `startPhotoCaptureTask()` (`main.cpp` line 829) pins the `photo_capture` task
  to **Core 1** (`cfg::PHOTO_CAPTURE_TASK_CORE = 1`), priority 2, stack 12288 B.
  The task runs `photoCaptureTask()` (line 764) which blocks on
  `ulTaskNotifyTake()` and performs `capturePhotoToStorage()` — camera +
  SD_MMC work — entirely on Core 1.
- `loop()` (line 1117) — the Arduino `loopTask` — runs on **Core 0** and
  drives every radio-related subsystem: `rgbLed::tick()`,
  `httpServer::handleClient()`, `processBleCentralDisconnect()`,
  `processPendingWifiOp()` (Wi-Fi FSM), `processPendingPref()`,
  `processPendingCapture()`, idle-timeout, deep-sleep.
- The NimBLE host task (`CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE`) and the
  `log_ble_stream` task (Core 0, priority 1 — per `BleLogStreaming.h` line 30)
  are both pinned to Core 0 by NimBLE / by the existing init.
- `loop()` ends with `delay(1)` (line 1177) so IDLE0 on Core 0 gets its tick.
- `configureWatchdogForConnectivity()` unsubscribes both cores' IDLE tasks
  from the Task WDT — with `loopTask` pinned to Core 0, a busy loop starves
  IDLE0 and the WDT panics on the *idle* task, a false positive — but keeps
  the WDT ARMED on `loopTask` at `cfg::LOOP_TASK_WDT_TIMEOUT_S`, fed at the
  bottom of `loop()`. Disabling it outright would leave a wedged SD-lock or
  radio wait with no recovery at all: the device stays awake and unreachable
  draining the battery instead of panic-rebooting into a clean boot.
  `releaseWatchdogForShutdown()` unsubscribes before the deep-sleep teardown,
  whose blocking waits legitimately exceed the budget.
- `BLE_WIFI_COEX_*` connection-interval + slave-latency tuning (lines
  172–176) plus `bleConnectivity::onWifiUp()`/`onWifiDown()` and
  `wifiManager::preferBleCoex()`/`restoreCoex()` give BLE+Wi-Fi the RF
  arbitration they need while co-located on Core 0.

**Remaining gaps closed in §4 (not objections):**
1. The `httpd` worker thread is pinned to Core 0 explicitly via
   `httpd_config_t.core_id = 0` at `httpServer::start()` so a future menuconfig
   change cannot silently move the polled `/logs` handler (or any handler) to
   Core 1.
2. The Core-1 photo worker is **not** subscribed to a watchdog — the global
   WDT is deinit'd. **Decision (device-side, not an objection):** leave the WDT
   off and rely on the existing Wi-Fi/BLE/NimBLE host-task panics for radio-side
   hangs, consistent with the current stance. The contract does not require a
   watchdog, so re-arming one against the Core-0 radio loop is out of scope.
3. `Logger::flush()` background task is pinned to Core 0 explicitly
   (`xTaskCreatePinnedToCore(..., 0)`) to honor "all radio-related work on
   Core 0".

## 2. Active Objections

> None. All four round-1 objections are resolved (see §3). The three round-2
> (R2) HITL resolutions are **device-side feasible** and have been folded into
> §1 verdict item 2 and §4 implementation mechanism: (a) full inactive-radio
> teardown in both directions — `NimBLEDevice::deinit(true)` is reused from
> the existing deep-sleep path; (b) 409 (not 503) for in-flight-work rejection
> — capture-in-flight and upload-in-flight share a single guard and the HTTP
> 409 / BLE `SWITCH_FAILED:<kind>` surface; (c) `SWITCH:<kind>` resets the
> inactivity timer — already accepted (feature.md §2.3), no device-side
> change. The 503 on `POST /transport` is now reserved exclusively for a
> true switch-failure-and-revert. The **revised round-3 (R3)** resolution —
> over Wi-Fi the app polls the EXISTING `GET /status` and diffs consecutive
> polls (NO new endpoint, NO `StatusEvent`/`EventsPage` schema, NO device-side
> event ring buffer) — is **device-side feasible** (it REMOVES the device work
> the withdrawn R3 had proposed; the only device-side consequence is a
> consistency guarantee on the existing `GET /status` handler — §4.4.2) and
> raises **no new objection**.

(none)

## 3. Resolved Objections

- Field: `SWITCH:wifi` credential source (feature.md §2.3; contracts/http
  `TransportSwitchRequest`; contracts/ble `SWITCH:<kind>`)
  Issue: `SWITCH:wifi` carries no body, so the device had no normative source
  for the SSID/password to bring Wi-Fi up.
  Resolved by: R1 §6 item 2 — reuses stored NVS STA creds; none stored ⇒
  `SWITCH_FAILED:wifi` / 503, stays on BLE. Verified in `openapi.yaml`
  `POST /transport` description (lines 463–471) and feature.md §2.3.1.
  Device-feasible: `WifiManager` already loads NVS creds via `loadCredentials()`.
  Status: resolved (R1)

- Field: `SWITCH:ble` "await BLE central" timeout (feature.md §2.3 step 4
  wifi→ble path; contracts/ble `LINK_READY`)
  Issue: no upper bound on the wait for a BLE central after tearing Wi-Fi
  down — soft-brick risk if the app is killed / out of range.
  Resolved by: R1 §6 item 3 — bounded wait ≤ 30 s for `LINK_READY`; timeout ⇒
  `SWITCH_FAILED:ble` / 503, revert to Wi-Fi. Verified in `openapi.yaml`
  `POST /transport` (lines 472–478) and §2.3.1. The exact constant
  `cfg::BLE_SWITCH_WAIT_LINK_READY_MS = 30000` lives in
  `esp32-s3/include/Config.h` (see §4.3), within the ≤ 30 s cap.
  Device-feasible: poll `bleConnectivity::isLinkReadyEmitted()` from `loop()`.
  Status: resolved (R1)

- Field: Switch re-entrancy (feature.md §5 Open Question §2.3)
  Issue: §2.3 did not define the device's reply to a second `SWITCH:<kind>` /
  `POST /transport` arriving mid-`SWITCHING`.
  Resolved by: R1 §6 item 4 — reject with `SWITCH_FAILED:<kind>` (BLE) / 409
  `{"error": "SWITCH_IN_PROGRESS"}` (HTTP); the in-flight switch completes;
  the no-op case is NOT re-entrant. Verified: `openapi.yaml` `POST /transport`
  has the explicit `409` response (lines 505–514). Device-feasible: a single
  `s_pendingSwitch` guard.
  Status: resolved (R1)

- Field: HTTP log streaming backpressure + concurrency + `SWITCH_FAILED:ble`
  observability (feature.md §2.4 / Open Questions §2.4 #3, #4)
  Issue: the dropped SSE `/logs/stream` had no backpressure/concurrency policy,
  and `SWITCH_FAILED:ble` observability over HTTP was unclear.
  Resolved by: R1 §6 item 1 + item 5 — HTTP logs are now **polled** `GET /logs?
  since&limit` returning `LogsPage` (snapshot of the BLE log ring buffer;
  concurrent with an active BLE Log Stream; sync/drop policy owned here in
  §4.4). `SWITCH:ble` issued over HTTP when Wi-Fi active → failure is HTTP 503
  (Wi-Fi not torn down until BLE confirmed); the BLE `SWITCH_FAILED:<kind>`
  token applies to BLE-issued switches. Verified: `/logs/stream` SSE is gone
  from `openapi.yaml`; `GET /logs` `listLogs` returns `LogsPage`
  (lines 524–583, 845–868); `LogStreamEvent` description rewritten
  (lines 810–843). Both halves resolved. Device-feasible: polled snapshot
  under the existing ring mutex (§4.4).
  Status: resolved (R1)

- Field: Async / device-initiated Status events over HTTP (feature.md §2.4.2
  `GET /status` polled — revised R3; contracts/http `DeviceStatus`;
  contracts/ble Status characteristic vocabulary)
  Issue: over Wi-Fi the app had no channel for the asynchronous half of the
  BLE Status characteristic — a short-button-press `PHOTO:<id>`, an
  unsolicited `GOING_TO_SLEEP`, and the `CONNECTED:`/`WIFI_READY:`/
  `LINK_READY`/`TRANSPORT:` tokens produced during a `SWITCH:` were all
  unreachable (BLE-only pushes), so a Wi-Fi-only client could miss device-
  initiated events the app would otherwise act on.
  Resolved by: **revised R3** §6 item 1 (the withdrawn earlier R3's
  `GET /events` endpoint + event ring buffer design is REMOVED). Over Wi-Fi
  the app polls the **EXISTING** `GET /status` endpoint and diffs consecutive
  polls to detect durable state changes — NO new endpoint, NO
  `StatusEvent`/`EventsPage` schema, NO device-side event ring buffer.
  Verified in `openapi.yaml`: `GET /events`, `StatusEvent`, and `EventsPage`
  are ABSENT; the existing `GET /status` `getDeviceStatus` returns
  `DeviceStatus` (lines 100–122 / 634–674) with `mode`/`current_transport`/
  `ip`/`ssid`/`rssi`/`storage_free`/`provisioning_strategy` — the channel the
  app polls. The one-shot, non-stateful tokens (`PONG`, `LINK_READY`,
  `LOG_REFUSED_MTU:<mtu>`, a short-button-press `PHOTO:<id>`/`PHOTO_FAILED`
  with no subscribed central, `GOING_TO_SLEEP` as a discrete event) stay
  **BLE-only**; over Wi-Fi the app observes their durable consequence via
  `/status` (or via the HTTP command's synchronous response). Broadening
  Wi-Fi-side capture notification is tracked as follow-up (feature.md §7).
  Device-feasible: R3 adds nothing to the device-side ring-buffer surface;
  the only device-side consequence is a consistency guarantee on the existing
  `GET /status` handler (§4.4.2). Well inside the ≤ 512 KB per-feature budget
  (it REMOVES device work vs. the withdrawn R3).
  Status: resolved (revised R3)

## 4. Implementation Plan

> Concretely describes the device-side work as `@esp32` will execute it. All
> open contract questions are now closed; the remaining decision points
> (inactive-radio mechanism, mid-capture sequencing, watchdog) are recorded
> here as device-side choices.

### 4.1 Transport state model (shared across parity + switch)
- Add to `esp32-s3/src/main.cpp` a new `enum class ActiveTransport : uint8_t
  { BleActive, WifiSta, WifiAp, WifiHotspot, Idle }` with a `static
  ActiveTransport s_activeTransport` initialised to `Idle` in `setup()`. This
  is the single source of truth for `TRANSPORT:<kind>` (BLE) and
  `current_transport` (HTTP).
- Add `const char* activeTransportKind()` returning `"ble"`, `"wifi_sta"`,
  `"wifi_ap"`, `"wifi_hotspot"`, `"idle"` — consumed by both
  `bleConnectivity::notifyTransport()` and the HTTP `GET /status` /
  `DeviceStatus.current_transport` field.
- Today `wifiManager::transportKind()` returns only `wifi_*`/`idle`. Plan
  change: leave `wifiManager::transportKind()` alone (it answers the Wi-Fi-mode
  question), and add a top-level `activeTransportKind()` in `main.cpp` that
  returns `"ble"` when `s_activeTransport == BleActive`, else delegates to
  `wifiManager::transportKind()`. This closes the "current code only emits
  wifi_*/idle" gap.
- Update `s_activeTransport` on every transition: boot Wi-Fi rejoin success →
  `WifiSta`; `START_AP` success → `WifiAp`; `HOTSPOT:` success →
  `WifiHotspot`; Wi-Fi teardown (`tearDownWifiAfterBleDisconnect()`,
  `shutdownRadiosAndDeepSleep()`) → `BleActive` if a BLE central is still
  connected, else `Idle`; `SWITCH:ble` success (LINK_READY + TRANSPORT:ble) →
  `BleActive`; `SWITCH:wifi` success → `WifiSta` (resolved NVS creds re-join).
- After every transition, emit `TRANSPORT:<kind>` on the Status characteristic
  (BLE) — this makes the token an authoritative transition signal, not only a
  `STATUS` query reply. `GET /status` (the synchronous reply to a status query)
  replies directly from the current `s_activeTransport` (§4.4.2 consistency
  guarantee) — no separate event row is written; over Wi-Fi the app observes
  the `current_transport` change by polling `/status` and diffing (revised R3).
- `s_activeTransport` (`uint8_t`) is read by the `GET /status` handler (httpd
  thread) and written by `loop()`. Read is a 32-bit-Xtensa atomic — safe. The
  transition `TRANSPORT:<kind>` notify path runs from `loop()` only, so no race.

### 4.2 HTTP command parity (requirement #1)
- Files / modules changed:
  - `esp32-s3/lib/HttpServer/HttpServer.cpp` — add handlers for the new
    endpoints listed below; each handler calls the SAME device-internal
    function as its BLE counterpart so observable semantics match by
    construction.
  - `esp32-s3/src/main.cpp` — expose thin C-linkage entry points the HTTP
    handlers call (mirroring `handleBleCommand`'s switch arms), plus a
    deferred-op queue mirror for the HTTP path (HTTP handlers run on the
    `httpd` worker thread, not `loop()`, so they cannot run `WiFi.*` /
    `Preferences.put*` directly — they queue work onto `s_pendingWifiOp` /
    `s_pendingSetPref` / `s_captureRequested` exactly as the BLE write
    callbacks do today, and `loop()` drains them).
  - No new library files; the existing `WifiManager`, `PhotoStore`,
    `Storage`, `Logger` APIs already expose everything the handlers need.
- GATT / HTTP surface (exact UUIDs/endpoints from `/contracts`):
  - `POST /wifi/scan` → calls `wifiManager::beginScan()` (same path as
    `PendingWifiOp::ScanWifi`); on `pollScan` success, returns
    `200 WifiScanResult { networks: [...] }` from `s_scanSsids`. No BLE notify
    (the HTTP client gets the JSON array, not the `NETWORKS:<csv>` token).
  - `POST /wifi/connect` `{ssid, password}` → queues
    `PendingWifiOp::Connect` (same path as BLE `CONNECT:`); on success
    responds `200 WifiConnectResult {mode:"STA", ip}` (mirrors the BLE
    `CONNECTED:STA` / `WIFI_READY:<ip>` double-notify collapsed into one
    response); on failure `503 Error`; empty SSID `400 Error`.
  - `POST /wifi/ap` → queues `PendingWifiOp::StartAp`; returns
    `WifiConnectResult {mode:"AP", ip}` on success, `503` on fail.
  - `POST /wifi/hotspot` `{ssid, password}` → queues `PendingWifiOp::Hotspot`;
    same shape as `/wifi/connect` with `mode:"HOTSPOT"`.
  - `POST /sleep` → sets `s_shutdownRequest = ShutdownRequest::SleepWithNotice`,
    responds `200 SleepResult {status:"sleeping"}`, then `loop()` runs
    `enterDeepSleepWithNotice()` (existing path). The HTTP connection is
    closed by the server after the 200 is sent (per `openapi.yaml`).
  - `POST /capture` → sets `s_captureRequested` (same as BLE CAPTURE); the
    HTTP handler waits on `s_captureDoneSem` for the Core-1 task to finish so
    it can return `200 CaptureResult {id}` synchronously. If a capture is
    already in flight (`s_captureInFlight`), respond `409 Error`. On capture
    failure respond `503 Error`. The Core-1 task already calls
    `bleConnectivity::notifyPhoto(id)` only if a central is subscribed — the
    HTTP path is independent of the notify; the HTTP handler gets the id
    directly from `capturePhotoToStorage`'s `outId`.
  - `POST /transport` `{transport: ble|wifi}` → `SWITCH:<kind>` parity. See
    §4.3.
  - `GET /prefs` → `200 DevicePrefs {provisioning_strategy}` from
    `wifiManager::provisioningStrategyString()`. (No NVS write; safe to run
    synchronously on the httpd thread — it's a small atomic read.)
  - `GET /logs?since&limit` → polled logs handler; see §4.4.
- Data & memory:
  - **Nine** route entries × ~120 B `httpd_uri_t` = ~1.1 KB static `.rodata`
    (the nine listed above).
  - With the R1 polled-logs design there is **no long-lived SSE socket**: a
    poll holds its socket only for the request duration, freeing ~3 KB of
    LWIP PCB that the dropped SSE plan kept live for the stream's lifetime.
    Worst case 2 concurrent command sockets × ~3 KB LWIP buffers = ~6 KB
    heap. I'll set `max_open_sockets = 4` to cap heap at ~12 KB worst-case.
  - Total incremental RAM (R1+R2+revised R3) <21 KB — far inside the 512 KB
    per-feature budget. (Revised R3 adds no ring buffer; the withdrawn R3's
    ~4.3 KB event ring is gone.)
  - No incremental flash budget concerns (handlers are small).

### 4.3 Switchable active transport (requirement #2)
- Files / modules: `esp32-s3/src/main.cpp` (transport state machine, switch
  entry points, timeout), `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp`
  (new `notifySwitching` / `notifySwitchFailed` Status-token helpers), and
  the HTTP `/transport` handler in `HttpServer.cpp`.
- New Config constants in `esp32-s3/include/Config.h`:
  - `BLE_PAYLOAD_SWITCHING[] = "SWITCHING"`;
  - `BLE_PAYLOAD_SWITCH_FAILED[] = "SWITCH_FAILED"`;
  - `BLE_SWITCH_WAIT_LINK_READY_MS = 30000` — the bounded wait for a BLE
    central to subscribe after re-advertising, within the ≤ 30 s contract cap
    (R1 #2). Chosen exactly at the cap so the app's client-side switch timeout
    can match (`≥` this value).
- `SWITCH:<kind>` over BLE: `handleBleCommand()` adds a new
  `bleCommandParser::CommandType::SWITCH` arm. If `kind` is unknown,
  `notifySwitchFailed(kind)` and stay. If `kind == s_activeKind`, no-op +
  `notifyTransport(kind)`. Otherwise:
  1. `notifySwitching(kind)` → `SWITCHING:<kind>`.
  2. Set `s_pendingSwitch = PendingSwitch(kind, oldKind)`; `loop()` runs the
     switch.
  3. On success `notifyTransport(newKind)`; on fail `notifySwitchFailed(kind)`
     + `notifyTransport(oldKind)`.
- `POST /transport` HTTP: handler validates `{transport}` is `ble`/`wifi`,
  else `400 Error`. If `transport == s_activeKind`, respond
  `200 TransportSwitchResult {transport, state:"active"}` (no-op). Otherwise
  check the in-flight-work guards (R2 #2 — see "Mid-capture / mid-upload" /
  "Re-entrancy" below); if any guard is tripped respond **409** with the
  matching `error` string and DO NOT queue a switch. Otherwise queue
  `s_pendingSwitch` and respond `200 TransportSwitchResult {transport,
  state:"switching"}`. The switch runs in `loop()`.
  - For wifi→ble, after the 200 the server closes the HTTP connection (per
    contract) — this is the "expected teardown" sentinel and the app must
    not treat it as failure. The actual Wi-Fi teardown happens during the
    switch execution in `loop()` (post-`LINK_READY`).
  - **`SWITCH_FAILED:ble` observability (R1 #5 + R2 #1):** with the inactive
    radio fully torn down (R2), `SWITCH:ble` is issued over HTTP **only**
    (BLE is down while Wi-Fi is active). Failure of an HTTP-issued `SWITCH:ble`
    surfaces as a **503** on the originating `POST /transport` request —
    the device does NOT tear Wi-Fi down until the new BLE link is confirmed,
    so the HTTP request can still return, then the device reverts to Wi-Fi.
    The BLE `SWITCH_FAILED:<kind>` token applies to BLE-issued switches
    (`SWITCH:wifi` over BLE while BLE is active, and any BLE-issued switch
    that fails for another reason); HTTP-issued switch failures surface via
    the HTTP status code — 409 for busy/re-entrant/in-flight, 400 bad kind,
    503 true-failure-and-revert.
  - On switch failure the next `GET /status` returns
    `current_transport = <oldKind>` (revert is observable on HTTP). The HTTP
    handler does NOT respond 503 for a switch that already returned 200
    `state:"switching"` — the 503 path is reserved for *synchronous* switch
    failures (e.g. NVS-creds-missing for `SWITCH:wifi`, resolved up front
    before responding) and for the async revert when `LINK_READY` times out
    (the device then re-reports `TRANSPORT:wifi_*` and a *new* `GET /status`
    will show the prior transport; the original 200-already-sent request is
    gone, but the revert is observable via the next status poll).
- `SWITCH:wifi` execution (loop side, R1 #1): load stored NVS creds, run
  `PendingWifiOp::BootRejoin` semantics. If no creds,
  `notifySwitchFailed("wifi")` (BLE) or `503 Error` (HTTP) and revert to
  `BleActive` (stay on BLE). On success `CONNECTED:<mode>` /
  `WIFI_READY:<ip>` are emitted by the existing `finalizeWifiBringUp()`
  double-notify, then `TRANSPORT:wifi_sta` and
  `s_activeTransport = WifiSta`.
- `SWITCH:ble` execution (loop side, R1 #2 + R2 #1):
  1. `notifySwitching("ble")` if responding over BLE.
  2. Save `s_activeTransport` as `oldKind`.
  3. `httpServer::stop()`; `mdnsManager::stop()`; `wifiManager::disconnect()`.
  4. **Rebuild the BLE stack** — because the ble→wifi teardown (below, and
     per R2 #1) fully `deinit`'d NimBLE, `bleConnectivity::init()` must run
     again (the new `bleConnectivity::teardown()` resets `s_initialized` so
     `init()` is no longer a no-op). After `init()`,
     `bleConnectivity::startAdvertising()` (idempotent via `isAdvertising()`).
     The rebuild is the only device-side consequence of the "BLE is fully
     torn down while Wi-Fi active" R2 decision — the cost is one extra
     `NimBLEDevice::init()` + `createServer()` + service/characteristic
     construction (~200 ms cold path, well under the 30 s cap) on each
     wifi→ble switch.
  5. Wait up to `BLE_SWITCH_WAIT_LINK_READY_MS` for `LINK_READY` — poll
     `bleConnectivity::isLinkReadyEmitted()` each loop tick (it's flipped by
     `StatusCharCallbacks::onSubscribe` and reset on the central's
     disconnect). During the wait the device continues `loop()` (BLE
     advertising + the `log_ble_stream` task), so the requesting central can
     re-subscribe.
  6. On `LINK_READY`: `notifyTransport("ble")`; `s_activeTransport = BleActive`.
  7. On timeout: `notifySwitchFailed("ble")` (if the requesting central is
     still subscribed; otherwise observable via a subsequent `GET /status`
     once Wi-Fi is restored). Revert: re-bring Wi-Fi up using stored NVS
     creds (same path as `SWITCH:wifi`), report `TRANSPORT:wifi_*`.
- Re-entrancy (R1 #3): a second `SWITCH:<kind>` / `POST /transport` arriving
  during `s_pendingSwitch != none` is rejected — BLE
  `notifySwitchFailed(kind)` for the second request's `kind`; HTTP `409
  Error` with body `{"error": "SWITCH_IN_PROGRESS"}`. The in-flight switch
  is NOT aborted; it completes and reports `TRANSPORT:<first_kind>`.
- **Mid-capture / mid-upload rejection (R2 #2, Lock/Busy) — 409, not 503:**
  - Reject a `SWITCH:<kind>` arriving while a capture is in-flight
    (`s_captureInFlight`) with `SWITCH_FAILED:<kind>` (BLE) / HTTP **409**
    `Error` body `{"error": "CAPTURE_IN_PROGRESS"}` and **do not revert**
    (no transport change occurred — the active transport is unchanged; no
    `SWITCHING:` is emitted). The in-flight capture completes on Core 1 and
    notifies `PHOTO:<id>`; the app retries the switch.
  - Reject a `SWITCH:<kind>` arriving while an HTTP `POST /upload` is
    in-flight (`s_uploadInFlight`, set on `/upload` handler entry and cleared
    on completion) with `SWITCH_FAILED:<kind>` (BLE) / HTTP **409** `Error`
    body `{"error": "UPLOAD_IN_PROGRESS"}`. The in-flight upload is NOT
    aborted (it finishes streaming to SD); the active transport is
    unchanged; no `SWITCHING:` is emitted.
  - Rationale: refusing to tear a transport down mid-capture avoids a
    half-stored JPEG and a lost `PHOTO:<id>`; refusing mid-upload avoids a
    truncated file on SD. Retries are cheap once the operation completes.
  - **HTTP 503 is now reserved for the true switch-failure+revert path
    only** — Wi-Fi couldn't come up, `LINK_READY` timeout, bad NVS creds
    for `SWITCH:wifi`. The 503 `error` string is free-form (`Error`
    schema); the existing message
    `{"error":"switch failed: <reason>"}` is kept and is distinct from the
    three 409 `error` strings (`SWITCH_IN_PROGRESS` / `CAPTURE_IN_PROGRESS`
    / `UPLOAD_IN_PROGRESS`).
- **Inactive-radio mechanism — full teardown in BOTH directions (R2 #1):**
  - **Switching to BLE → full Wi-Fi teardown** (unchanged from R1 plan):
    `httpServer::stop()`; `mdnsManager::stop()`; `wifiManager::disconnect()`.
    This makes `feature.md` §2.5's "HTTP command endpoints are NOT reachable
    while BLE is active" **observable** (the server is literally down), and
    reclaims the LWIP socket budget. It satisfies the ≤ 100 mA
    continuous-draw ceiling better than keeping Wi-Fi idle. The polled
    `GET /logs` handler is part of the same httpd instance, so it is NOT
    reachable while BLE-active — a device guarantee, not a "not required".
  - **Switching to Wi-Fi → full BLE teardown (R2 #1, NEW):** after the
    device reports `TRANSPORT:wifi_*` (HTTP parity is now reachable), the
    device fully tears BLE DOWN — the NimBLE GATT server, advertising, and
    BLE controller resources all release. The BLE central is disconnected
    and the app treats that disconnect as the expected end-of-BLE-session
    (analogous to `GOING_TO_SLEEP`). Concretely the teardown sequence (in
    `loop()`, single-threaded, after `notifyTransport("wifi_*")`):
    1. `bleConnectivity::stopAdvertising()` — `NimBLEAdvertising::stop()`
       (existing helper, idempotent).
    2. If a central is connected: `pServer->disconnect(<connHandle>)` +
       `pServer->clearAllBondingInfo()` (or equivalent graceful disconnect)
       so the central sees a clean disconnect indistinguishable from
       `GOING_TO_SLEEP`'s end-of-session.
    3. `bleLogStreaming::stop()` — cancel the `log_ble_stream` task's
       subscription gate so it stops referencing the (to-be-freed)
       characteristic.
    4. `NimBLEDevice::deinit(true)` — the SAME call `shutdownRadiosAndDeep-
       Sleep()` (`main.cpp:1095`) already uses for deep sleep; releases
       controller + host task memory. After this the Baby Control service
       is unreachable and the freed heap ~16–24 KB is returned to the
       budget.
    5. `bleConnectivity::resetInitializedForTeardown()` —
       **NEW** tiny helper that flips the file-static `s_initialized=false`
       so a subsequent `bleConnectivity::init()` (on wifi→ble) is NOT a
       no-op and rebuilds the GATT server. Without this flip `init()` early-
       returns and the wifi→ble revert path is broken.
    6. Serial log line: `LOG_INFO(TAG_BLE, "BLE torn down after
       TRANSPORT:%s (central disconnected)", newKind)` — see §6 E2E asserts.
    A subsequent `SWITCH:ble` (over HTTP) re-runs `bleConnectivity::init()`
    which re-`NimBLEDevice::init()`, re-`createServer()`, re-creates the four
    characteristics (Command / Status / Log Control / Log Stream) and re-spawns
    the `log_ble_stream` task. Cold rebuild is ~200 ms, well under the 30 s
    bounded wait. The `BLE_SWITCH_WAIT_LINK_READY_MS = 30000` constant is
    UNCHANGED.
  - **Watchdog/WDT on the teardown path:** the global Task WDT is already
    deinit'd (§1 gap #2), so the synchronous `NimBLEDevice::deinit(true)`
    (which can block ~tens of ms tearing down the host task) cannot trip a
    WDT. The teardown runs from `loop()` (Core 0) so no Core-1 photo cap-
    ture races it; the existing `waitForCaptureIdle()` gate runs first to
    avoid mid-capture teardown issues.
  - **Removed R1 §2.3.1 branch.** The earlier R1 mechanism "Switching to
    Wi-Fi → BLE idle keep-up" (NimBLE never deinit'd outside deep sleep)
    and its corollary "a `SWITCH:ble` issued over BLE when Wi-Fi is active
    completes immediately with `TRANSPORT:ble`" are **REMOVED** — R2 #1
    makes BLE unreachable while Wi-Fi is active, so the corollary is impos-
    sible. Cleaned up here in §4 and in the verdict text (§1 item 2).
  - Serial-log evidence asserted by E2E (§6): the wifi→ble test asserts a
    `"Wi-Fi disconnected"` line; the ble→wifi test asserts a `"BLE torn down
    after TRANSPORT:wifi_"` + `"central disconnected"` line (replaces the
    earlier "absence of any BLE-teardown line" assertion that the R1 keep-up
    path used). Both lines are emitted by the transition logger in §4.5.
- Log format & error handling: every transition logs
  `LOG_INFO(TAG_SYS, "transport %s -> %s (core=%d, %s)", oldKind, newKind,
  xPortGetCoreID(), reason)` so the serial log is the authoritative audit
  trail AND the Core-0 evidence. Failures log
  `LOG_WARNING(TAG_SYS, "switch %s failed (core=%d, reason=%s), reverting to
  %s", kind, xPortGetCoreID(), reason, oldKind)`.

### 4.4 Polled HTTP logs (`GET /logs?since&limit`) — R1 #1/#4
- The handler runs on the ESP-IDF `httpd` worker thread (Core 0). The `httpd`
  instance is pinned to Core 0 explicitly in the `httpd_config_t`
  (`core_id = 0`) at `httpServer::start()` so a future menuconfig rotation
  cannot move it to Core 1.
- It snapshots the SAME 4 KB `Logger` ring buffer the BLE Log Stream reads.
  The ring uses a FreeRTOS mutex (`bleLogStreaming`'s ring mutex, per
  `BleLogStreaming.h`). The poll is **concurrent-safe** with an active BLE Log
  Stream: both readers take the ring mutex to iterate.
- **Per-request algorithm (bounds mutex hold time + RAM):**
  1. Parse `since` (default 0) and `limit` (clamp 1..500; default 200) from
     the query string. Malformed values clamp to defaults (no 400 — the
     contract's only error response is `500`).
  2. `httpd_resp_set_type(req, "application/json")`.
  3. Begin the `LogsPage` JSON: `{"entries":[`.
  4. For up to `limit` iterations: take the ring mutex, copy ONE entry's
     fields (level:int, tag:char[], msg:char[], time:uint) into a small local
     `LogStreamEvent` struct (~256 B worst case), release the mutex, format
     the entry as `{"level":...,"tag":...,"msg":...,"time":...,"v":0}` and
     append it (with a leading `,` after the first) via
     `httpd_resp_send_chunk`. This bounds mutex hold to ~microseconds per
     entry and per-request RAM to ~one entry plus the chunk buffer.
  5. Track `next_since` (the `time` of the last emitted entry, or the
     unchanged `since` when nothing matched) and `truncated` (true iff the
     ring had more entries with `time >= since` than `limit` allowed —
     detectable by checking the next ring entry after the loop).
  6. Append `],"next_since":N,"truncated":B}` and finish.
- **Drop / bounds policy (owns the §2.4 contract clause):**
  - The ring is **drop-oldest on overflow** (existing BLE behaviour, with the
    shared `droppedLines` counter logged as a `WARNING`). The poll simply
    reads whatever is currently in the ring at snapshot time — entries dropped
    between two polls are absent from the later page (they're gone from the
    ring); their loss is reflected in the `droppedLines` WARNING on the serial
    log, not in the `LogsPage` payload (the contract gives the page no drop
    counter field).
  - There is **no slow-consumer backpressure case** over polled HTTP (a wedged
    poll just returns a stale page; the next poll catches up or sees the ring
    shorter). This is the key simplification R1's switch from SSE to polling
    buys — the dropped SSE design needed a wedged-consumer close policy; the
    polled path does not.
  - Concurrency: a poll MAY run concurrently with an active BLE Log Stream
    (and with the SD flusher). All three take the ring mutex per entry, so
    they never corrupt each other; at worst they interleave reads (a given
    entry is consumed by at most one reader per poll/notify — the BLE Log
    Stream task drains-and-notifies, the poll copies-and-continues, the SD
    flusher copies-and-writes; they read disjoint cursors so no entry is
    duplicated or lost across consumers as long as the ring hasn't wrapped).
- **Heap win vs. the dropped SSE:** the polled path holds its LWIP socket only
  for the request duration, freeing ~3 KB of steady-state heap (one PCB) that
  the SSE design kept live for the stream's lifetime. Per-request working set
  is ~one `LogStreamEvent` (~256 B) + the httpd chunk buffer (~1.4 KB) —
  ~1.7 KB transient, well inside budget.
- No MTU gate over HTTP (per contract); the poll starts unconditionally.

### 4.4.2 Polled — `GET /status` consistency guarantee (revised R3)
- R3 adds **NO** new endpoint, schema, or device-side ring buffer. The
  async-notification surface over Wi-Fi is the EXISTING `GET /status`
  snapshot (already implemented per R1/R2): the app polls `GET /status` and
  diffs consecutive polls to observe durable state changes — `current_transport`
  (mirrors `TRANSPORT:<kind>`), `mode`/`ip` (mirror `CONNECTED:<mode>`/
  `WIFI_READY:<ip>`), `provisioning_strategy`, `ssid`/`rssi`/`storage_free`.
  An unreachable `/status` (the poll fails / times out) mirrors `GOING_TO_SLEEP`
  / the ble→wifi expected BLE disconnect. This is the entire R3 surface on the
  device side; there is nothing to register, no new mutex, no new ring, no new
  `httpd_uri_t`.
- **Consistency guarantee (the only R3 device-side requirement).** The fields
  the app diffs across polls — `current_transport`, `mode`, `ip`, `ssid`,
  `rssi`, `storage_free`, `provisioning_strategy` — MUST be updated atomically
  so a poll observes a consistent snapshot mid-switch (the app must never see,
  for example, `current_transport: wifi_sta` while `mode: IDLE` /
  `ip: <stale_ble-era value>`). Mechanism: the `GET /status` handler builds the
  `DeviceStatus` JSON object under the existing mutex that already guards
  `s_activeTransport` / the `WifiManager` mode-ip fields (per R1/R2,
  `s_activeTransport` drives `current_transport`; `WifiManager` drives
  `mode`/`ip`/`ssid`/`rssi`). Concretely the handler:
  1. Takes the existing transport/mode guard mutex (the same one the BLE
     `STATUS` query path already takes — reuse, do not introduce a new
     mutex; `provisioning_strategy` is NVS-backed atomic read and needs no
     guard; `storage_free` is a `Storage::freeBytes()` read that is fine to
     sample outside the mutex).
  2. Samples `s_activeTransport`, the current `WifiManager` mode/ip/ssid/rssi,
     the NVS `provisioning_strategy`, and the current `storage_free` into a
     local `DeviceStatus` struct.
  3. Releases the mutex.
  4. Serialises that local struct to JSON in one pass via
     `httpd_resp_send_chunk` (or `httpd_resp_sendstr`) and returns 200.
  This bounds mutex hold to single-digit microseconds and guarantees the poll
  sees a coherent set of values reflecting a single transport/mode instant —
  the bound a diffing app relies on to not mis-attribute a transient mismatch
  during a switch.
- **No state leak across transport.** Because `WifiManager` and
  `s_activeTransport` are the authoritative sources, when the device switches
  BLE→Wi-Fi the previously-BLE-era values are naturally overwritten on the
  `loop()` side BEFORE `notifyTransport("wifi_*")` (and BEFORE the BLE stack
  teardown per R2 #1), so the first `GET /status` poll after `TRANSPORT:wifi_*`
  reports the new `current_transport` AND the matching `mode`/`ip`.
  Conversely, after a Wi-Fi→BLE switch the HTTP server is torn down (R2 #1),
  so `GET /status` is unreachable while BLE is active — the app reads the
  BLE Status characteristic instead; there is no stale-`DeviceStatus` window
  to worry about on that direction.
- **One-shot, non-stateful tokens stay BLE-only** — `PONG`, `LINK_READY`,
  `LOG_REFUSED_MTU:<mtu>`, a short-button-press `PHOTO:<id>`/`PHOTO_FAILED`
  with no subscribed central, and `GOING_TO_SLEEP` as a discrete event. The
  device does NOT try to surface these over HTTP. `GET /status` reflects
  durable state only; it will not carry these one-shots. This is the accepted
  parity scope (feature.md §2.4.2); broadening Wi-Fi-side capture notification
  is tracked as follow-up (§7 / feature.md §7).
- **Tests (revised R3):** no event-ring / `GET /events` unit tests are added
  (none apply — there is no ring, no handler, no schema). The R3 device-side
  guarantee is observable via the EXISTING `GET /status` handler, exercised
  by an adjusted E2E assertion (see §6 `test_switch_ble_to_wifi_succ.py`:
  after `TRANSPORT:wifi_*` a polled `GET /status` returns `current_transport`
  reflecting the new wifi kind — the async switch completion is observable
  over HTTP without a push channel).

### 4.5 Core-0 co-location (requirement #3) — confirmed by the WIP
The uncommitted WIP on this branch already satisfies requirement #3:
- `startPhotoCaptureTask()` (`main.cpp` line 829) → `photo_capture` task on
  **Core 1** (`cfg::PHOTO_CAPTURE_TASK_CORE = 1`), priority 2, stack 12288 B.
  The task performs `capturePhotoToStorage()` (camera + SD_MMC writes)
  entirely on Core 1.
- `loop()` (the Arduino `loopTask`, line 1117) runs on **Core 0** and drives
  every radio-related subsystem (`httpServer::handleClient()`, Wi-Fi FSM,
  BLE central-disconnect teardown, the polled `/logs` handler indirectly via
  the httpd worker, the existing `GET /status` handler indirectly via the
  httpd worker, NimBLE host task, the `log_ble_stream` task).
- `loop()` ends with `delay(1)` so Core 0's IDLE task gets its tick.
- `configureWatchdogForConnectivity()` unsubscribes both cores' idle tasks
  from the Task WDT (the Core-0 co-location makes an IDLE0 trip a false
  positive) and subscribes `loopTask` instead, at
  `cfg::LOOP_TASK_WDT_TIMEOUT_S`. **Decision revised:** the WDT stays ON,
  aimed at the task whose wedging actually matters. The firmware has several
  genuinely blocking waits (SD bus lock, Core-1 capture rendezvous, logger
  flush) and a panic-reboot is the only field recovery from any of them.
- `BLE_WIFI_COEX_*` connection-interval (100–200 ms) + slave-latency (4) +
  supervision-timeout (4000 ms) tuning + the `preferBleCoex` / `restoreCoex`
  FIFO on every coexistence transition (already wired in `WifiManager.cpp`)
  give NimBLE + Wi-Fi the RF arbitration they need while co-located on Core
  0.
- The `BLE_NETWORKS_NOTIFY_*` retry pattern (every 250 ms × 3) for Status
  notifies that would be dropped when the RF arbiter is Wi-Fi-biased (already
  in `finishScanNotify()` line 192).

**Plan additions (not in the WIP, deferred to implementation):**
1. Pin the `httpd` worker to Core 0 explicitly (§4.4) so the polled
   `/logs` handler cannot silently land on Core 1.
2. Pin the `Logger::flush()` background task to Core 0 (currently relies on
   the default `xTaskCreate` core affinity — make it explicit with
   `xTaskCreatePinnedToCore(..., 0)`).
3. Add an explicit serial log line at every confirmed transition tagged
   `TAG_SYS` showing `"core=%d"` (from `xPortGetCoreID()`) so the E2E serial
   log asserts (§6) can verify every radio-side thing actually ran on Core 0.
   The existing line `"Arduino loopTask on core %d (WiFi/BLE affinity)"` is
   in place at line 910; the `photo_capture` task already logs
   `"photo_capture task running on core %d"` at line 765.

### 4.6 Thread-safety / shared state
- The `Logger` ring buffer is read by THREE consumers (BLE log-stream task,
  the HTTP `/logs` poll, and the SD flusher). All three take the existing ring
  mutex per entry (see §4.4 step 4), so reads are mutually exclusive and
  never corrupt. `httpd_resp_send_chunk` is RTOS-thread-safe per the httpd
  contract, so the poll handler can serialize off-mutex.
- `s_activeTransport` (`uint8_t`) is read by the `GET /status`, `/logs`
  handlers (httpd thread) and written by `loop()`. Read is a
  32-bit-Xtensa atomic — safe. The transition `TRANSPORT:<kind>` notify path
  runs from `loop()` only, so no race. `GET /status` samples
  `s_activeTransport` + the `WifiManager` mode-ip fields under the existing
  transport/mode guard mutex (§4.4.2), so a poll observes a coherent
  `DeviceStatus` snapshot mid-switch.
- `s_pendingSwitch` / `s_captureInFlight` are set under the existing
  `s_pendingOpMutex` (the same mutex that guards `s_pendingWifiOp` today), so
  the httpd-thread `/transport` and `/capture` handlers and `loop()` agree on
  state without a TOCTOU window for re-entrancy / mid-capture rejection.

### 4.7 Unity host tests under `esp32-s3/tests/unit/`
- `test_transport_state/test_transport_state.cpp` — asserts the
  `activeTransportKind()` mapping returns `"ble"`/`"wifi_sta"`/`"idle"` for
  every `ActiveTransport` value, including the new `BleActive` case (closes
  the "current code only emits wifi_*/idle" gap).
- `test_switch_parser/test_switch_parser.cpp` — extends
  `BleCommandParser` tests for the new `SWITCH:<kind>` opcode: first-colon
  split, unknown `kind` → `CommandType::Unknown`, `SWITCH:ble` /
  `SWITCH:wifi` accepted.
- `test_switch_creds_missing/test_switch_creds_missing.cpp` — mocks an empty
  NVS-creds store and asserts `SWITCH:wifi` returns `SWITCH_FAILED:wifi` (or
  the HTTP `503`) and leaves `s_activeTransport` unchanged.
- `test_switch_ble_timeout/test_switch_ble_timeout.cpp` — mocks the
  `LINK_READY`-never-fires path, advances the fake clock past
  `BLE_SWITCH_WAIT_LINK_READY_MS`, and asserts the device reverts to the prior
  Wi-Fi transport and emits `SWITCH_FAILED:ble`.
- `test_switch_reentrancy/test_switch_reentrancy.cpp` — asserts a second
  `SWITCH:<kind>` arriving mid-`SWITCHING` is rejected (BLE
  `SWITCH_FAILED:<kind>`; HTTP 409) and the in-flight switch completes.
- `test_switch_mid_capture/test_switch_mid_capture.cpp` — asserts a
  `SWITCH:<kind>` arriving while `s_captureInFlight` is true returns
  `SWITCH_FAILED:<kind>` (BLE) / **409** (HTTP, body
  `{"error":"CAPTURE_IN_PROGRESS"}`) and does NOT change
  `s_activeTransport`.
- `test_switch_mid_upload/test_switch_mid_upload.cpp` — (NEW for R2 #2)
  asserts a `SWITCH:<kind>` arriving while `s_uploadInFlight` is true
  returns `SWITCH_FAILED:<kind>` (BLE) / **409** (HTTP, body
  `{"error":"UPLOAD_IN_PROGRESS"}`) and does NOT change
  `s_activeTransport`; the in-flight upload is NOT aborted.
- `test_switch_ble_teardown/test_switch_ble_teardown.cpp` — (NEW for R2
  #1) asserts that after a `SWITCH:wifi` that reaches `TRANSPORT:wifi_*`,
  `bleConnectivity::isAdvertising()` is false, the GATT server is torn
  down (`s_initialized` reset), and a subsequent `SWITCH:ble` re-runs
  `bleConnectivity::init()` and rebuilds the four characteristics.
- `test_polled_logs/test_polled_logs.cpp` — mocks the ring buffer, asserts
  `GET /logs?since&limit` returns entries oldest-first with `time >= since`,
  clamps `limit` to 1..500, sets `next_since` to the last entry's `time` (or
  the unchanged `since` when empty), and sets `truncated` true when the ring
  had more matching entries than `limit` allowed.
- (No `test_event_ring_*` / `test_polled_events` / `test_button_photo_over_http_events`
  unit tests are added — revised R3 introduces no event ring, no `GET /events`
  handler, no `StatusEvent`/`EventsPage` schema, so there is nothing to test
  beyond the existing `GET /status` consistency exercised by the unit tests
  below + the E2E §6 `test_switch_ble_to_wifi_succ.py` assertion.)
- `test_status_snapshot_consistent/test_status_snapshot_consistent.cpp` —
  **(NEW for revised R3)** mocks `s_activeTransport` + `WifiManager` and
  asserts the `GET /status` handler samples `current_transport`, `mode`,
  `ip`, `ssid`, `rssi`, `storage_free`, `provisioning_strategy` under the
  existing transport/mode guard mutex into a local `DeviceStatus` so a poll
  never observes a transient mismatch mid-switch (e.g. `current_transport:
  wifi_sta` paired with `mode: IDLE` + a stale `ip`). Replaces the four
  withdrawn-R3 event-ring tests.
- After implementation, run `./test.sh all` and document results in
  `features/<feature>/negotiation.log` as `tested:` lines.

## 5. Commit Plan
> Ordered Conventional Commit subjects (≤ 50 chars). Each is one atomic commit.

1. `feat(ble): parse SWITCH:<kind> opcode` — extend `BleCommandParser` to
   recognise `SWITCH:ble`/`SWITCH:wifi` and reject unknown kinds.
2. `feat(ble): emit SWITCHING/SWITCH_FAILED tokens` — add Status
   `notifySwitching`/`notifySwitchFailed` helpers + payload constants.
3. `feat(transport): add ActiveTransport state model` — `enum ActiveTransport`
   in `main.cpp`, `activeTransportKind()`, transition hooks.
4. `feat(transport): report current_transport=ble` — closes the gap that
   `transportKind()` only returned `wifi_*`/`idle` today.
5. `feat(transport): SWITCH:wifi uses NVS creds` — switch to Wi-Fi using
   stored NVS credentials; fail with `SWITCH_FAILED:wifi` when none.
6. `feat(transport): SWITCH:ble LINK_READY timeout` — bounded 30 s wait for
   `LINK_READY` with revert-to-Wi-Fi on timeout.
7. `feat(transport): reject re-entrant SWITCH` — BLE `SWITCH_FAILED` / HTTP
   409 for a second switch mid-`SWITCHING`.
8. `feat(transport): reject SWITCH during inflight work` — 409
   `CAPTURE_IN_PROGRESS` / `UPLOAD_IN_PROGRESS` when a capture or upload is
   in-flight; active transport unchanged; in-flight op NOT aborted.
9. `feat(transport): full inactive-radio teardown` — R2 #1: after
   `TRANSPORT:wifi_*` the device fully tears BLE DOWN
   (`bleConnectivity::teardown()` + `NimBLEDevice::deinit(true)` + reset
   `s_initialized`); after `TRANSPORT:ble` the device fully tears Wi-Fi DOWN
   (`httpServer::stop()` + `mdnsManager::stop()` + `wifiManager::disconnect()`).
   Polled `GET /logs` is not reachable while BLE-active (httpd is down).
10. `feat(http): POST /wifi/{scan,connect,ap,hotspot}` — HTTP parity for the
    Wi-Fi control opcodes; delegates to the existing `PendingWifiOp` queue.
11. `feat(http): POST /sleep + POST /capture` — HTTP parity for the
    sleep/capture opcodes; photo result delivered in-line via the Core-1
    semaphore.
12. `feat(http): POST /transport + GET /prefs` — HTTP parity for the switch
    and prefs-read opcodes.
13. `feat(http): polled GET /logs handler` — snapshot the BLE log ring buffer
    under the ring mutex; return `LogsPage`; concurrent with the BLE Log
    Stream.
14. `feat(http): atomic DeviceStatus snapshot` — revised R3: the existing
    `GET /status` handler samples `current_transport`/`mode`/`ip`/`ssid`/`rssi`/
    `storage_free`/`provisioning_strategy` under the existing transport/mode
    guard mutex into a local `DeviceStatus` so a poll observes a coherent
    snapshot mid-switch; the async switch completion is thus observable over
    HTTP without a push channel (app polls `/status` and diffs consecutive
    polls). No new endpoint / schema / ring buffer.
15. `feat(core): pin httpd + logger flush to Core 0` — explicit Core-0
    affinity for the polled-logs and log-flush tasks so the Core-1 photo
    worker is the only thing off-Core-0.
16. `test(transport): unit tests for switch + logs` — Unity host tests under
    `esp32-s3/tests/unit/` (see §4.7), including the revised-R3
    `test_status_snapshot_consistent` test.
17. `test(e2e): switch+parity+affinity on Wokwi` — E2E tests under
    `esp32-s3/tests/e2e/` (see §6; the revised-R3 assertion is folded into
    `test_switch_ble_to_wifi_succ.py`).

> No `feat(http): polled GET /events status channel` and no `test(events):
> unit tests for event ring + /events` commit — both were part of the
> withdrawn R3 and are REMOVED. Revised R3 adds commit 14
> (`feat(http): atomic DeviceStatus snapshot`) only; it modifies the
> existing `GET /status` handler, registers nothing new.

## 6. E2E Test Plan

> E2E tests under `esp32-s3/tests/e2e/` run on the Wokwi simulator (or its
> serial-loopback mode for the in-scope assertions). The Wi-Fi path is
> simulated by the existing `WOKWI_SIMULATION` build guard; tests assert on
> the serial log, which is the authoritative device-side audit trail.

### `01_system_ready/test_boot_reports_core_affinity.py`
- **User Story**: On boot the device serial log reports the Arduino loopTask
  (Core 0, WiFi/BLE affinity) and the `photo_capture` task (Core 1) so the
  Core-0 co-location requirement is observable from the device side.
- **Steps**: `wait-serial "Arduino loopTask on core 0"` → `wait-serial
  "photo_capture task running on core 1"`.
- **Assertions**: serial log contains `"Arduino loopTask on core 0
  (WiFi/BLE affinity)"` AND `"photo_capture task running on core 1"`.

### `01_system_ready/test_boot_initial_transport.py`
- **User Story**: On a cold boot with no stored Wi-Fi creds the device reports
  `TRANSPORT:idle`; once a BLE central connects and enables notifications the
  device reports `TRANSPORT:ble`.
- **Steps**: `wait-serial "cold boot"` → `wait-serial "TRANSPORT:idle"` →
  simulate BLE central subscribe (serial-injected LINK_READY) → `wait-serial
  "TRANSPORT:ble"`.
- **Assertions**: `"TRANSPORT:idle"` then `"LINK_READY emitted"` then
  `"TRANSPORT:ble"`.

### `02_nominal_capture/test_switch_ble_to_wifi_succ.py`
- **User Story**: A `SWITCH:wifi` over BLE with stored NVS Wi-Fi creds brings
  Wi-Fi up, the device emits `SWITCHING:wifi` → `CONNECTED:STA` /
  `WIFI_READY:<ip>` → `TRANSPORT:wifi_sta`, and the HTTP `/status` endpoint
  now reports `current_transport: wifi_sta`. Asserts BLE IS fully torn down
  on this direction (R2 #1 full inactive-radio teardown) — the BLE central is
  disconnected as the expected end of the BLE session, analogous to
  `GOING_TO_SLEEP`. Also asserts the **revised-R3** async-over-HTTP
  guarantee: after `TRANSPORT:wifi_*` a polled `GET /status` reflects the
  new wifi kind in `current_transport` AND a coherent snapshot (`mode: STA`,
  `ip: <resolved>`) — i.e. the async switch completion is observable over
  HTTP by polling `/status` and diffing consecutive polls, with no push
  channel and no transient mid-switch mismatch.
- **Steps**: boot → seed NVS via `CONNECT:<ssid>:<pw>` (over BLE) → wait for
  `WIFI_READY:<ip>` → `wait-serial "TRANSPORT:ble"` (or back to wifi) →
  `SWITCH:wifi` → `wait-serial "SWITCHING:wifi"` → `wait-serial
  "CONNECTED:STA"` → `wait-serial "WIFI_READY:"` → `wait-serial
  "TRANSPORT:wifi_sta"` → `wait-serial "BLE torn down after
  TRANSPORT:wifi_"` → `wait-serial "central disconnected"` → `GET /status`
  (HTTP poll #1) → assert `current_transport: wifi_sta` AND `mode: STA` AND
  `ip: <the resolved IP, non-empty>` (coherent snapshot); `GET /status`
  poll #2 shortly after → assert `current_transport` unchanged and `mode`/`ip`
  consistent with poll #1 (diff detects no spurious change).
- **Assertions**: serial log contains `SWITCHING:wifi` → `CONNECTED:STA` →
  `WIFI_READY:` → `TRANSPORT:wifi_sta` → a `"BLE torn down after
  TRANSPORT:wifi_"` line in order; the line includes the substring
  `"central disconnected"`; HTTP `/status` (poll #1) reports
  `current_transport: wifi_sta` AND `mode: STA` AND `ip` non-empty
  (coherent — no transient mid-switch mismatch — this is the revised-R3
  assertion); `/status` poll #2 is consistent with poll #1.

### `02_nominal_capture/test_switch_wifi_to_ble_succ.py`
- **User Story**: A `SWITCH:ble` over HTTP tears down Wi-Fi, the device emits
  `SWITCHING:ble` (on the BLE status channel — the requesting central is
  still on BLE alongside Wi-Fi), tears Wi-Fi down, a BLE central subscribes,
  the device emits `LINK_READY` then `TRANSPORT:ble`. Asserts Wi-Fi IS fully
  torn down (R2 #1 inactive-radio full teardown) and the polled `GET /logs`
  becomes unreachable while BLE is active.
- **Steps**: boot → provision over BLE → `SWITCH:wifi` → wait
  `TRANSPORT:wifi_sta` → `POST /transport {transport:"ble"}` →
  `wait-serial "SWITCHING:ble"` → `wait-serial "Wi-Fi disconnected"` →
  simulate BLE central subscribe → `wait-serial "LINK_READY emitted"` →
  `wait-serial "TRANSPORT:ble"` → attempt `GET /logs` (HTTP) → assert the
  connection is refused/unreachable (httpd is down).
- **Assertions**: serial log contains `SWITCHING:ble` → `Wi-Fi disconnected`
  → `LINK_READY emitted` → `TRANSPORT:ble` in order; a subsequent `GET
  /logs` HTTP request does NOT succeed (server unreachable).

### `02_nominal_capture/test_command_parity_capture_http.py`
- **User Story**: `POST /capture` over HTTP returns
  `200 CaptureResult {id}` and the device durably stores the photo. This
  validates command parity (the same capture path as BLE) without BLE being
  the active transport.
- **Steps**: boot → BLE provision → `SWITCH:wifi` → wait
  `TRANSPORT:wifi_sta` → `POST /capture` → HTTP response assertion
  `{"id":N}` (captured by the test harness's HTTP mock) → `wait-serial
  "[SAVED] /photos/photo_<N>.jpg"`.
- **Assertions**: serial log contains `[SAVED] /photos/photo_<NNNNNN>.jpg`
  matching the returned `id`.

### `02_nominal_capture/test_polled_logs.py`
- **User Story**: `GET /logs?since&limit` returns a `LogsPage` of
  `LogStreamEvent` entries whose `time >= since`, oldest-first, with
  `next_since` and `truncated` for paging. Validates the polled HTTP log
  access surface (R1 #1/#4).
- **Steps**: boot → BLE provision → `SWITCH:wifi` → wait
  `TRANSPORT:wifi_sta` → note `millis()` cursor T0 → trigger several log
  lines (issue `PING` ×3) → `GET /logs?since=T0&limit=200` → assert the
  response is JSON `{"entries":[...],"next_since":N,"truncated":false}`
  with each entry shaped `{"level":...,"tag":...,"msg":...,"time":...,
  "v":0}`; assert the `PING`-triggered lines appear with `time >= T0`.
- **Assertions**: HTTP response is a valid `LogsPage`; ≥ 3 entries with
  `time >= T0`; `next_since` equals the last entry's `time`;
  `truncated == false`.

### `02_nominal_capture/test_polled_logs_concurrent_with_ble.py`
- **User Story**: `GET /logs` MAY run concurrently with an active BLE Log
  Stream; both read the same ring buffer without corruption (R1 #4
  concurrency half).
- **Steps**: boot → BLE provision → start BLE Log Stream (Log Control START)
  → `SWITCH:wifi` → wait `TRANSPORT:wifi_sta` → issue `PING` ×5 (triggers
  both the BLE log-stream notify and ring entries) → `GET /logs?since=0`
  → assert the HTTP page contains the `PING`-triggered entries AND the BLE
  stream received them too.
- **Assertions**: both the HTTP `LogsPage.entries` and the BLE Log Stream
  received the `PING`-triggered entries; no parse error on either side.

### `02_nominal_capture/test_button_photo_ble_only_over_wifi.py`
- **(REVISED R3)** — **User Story**: While the device is Wi-Fi-active (no BLE
  central connected), a SHORT physical button press triggers a capture that
  the device durably stores and emits as `PHOTO:<id>` on the BLE Status
  characteristic. Because BLE is down (R2 full inactive-radio teardown), no
  BLE central receives the push. Per the revised R3 (feature.md §2.4.2), the
  short-button-press `PHOTO:<id>`/`PHOTO_FAILED` is a **one-shot, non-stateful
  token** that **stays BLE-only** — there is no `GET /events` channel to carry
  it over Wi-Fi, and `GET /status` reflects durable state only (it does NOT
  carry the photo event). This test asserts exactly that scope: the device
  durably stores the photo and emits `PHOTO:<id>` on the BLE Status
  characteristic; over Wi-Fi the app observes only the durable consequence
  (a subsequent `GET /photos/<id>` returns the JPEG) — broadening Wi-Fi-side
  capture notification is tracked as follow-up (feature.md §7). This
  documents the accepted R3 boundary, NOT an event-ring channel (the
  withdrawn R3's `GET /events` `PHOTO` row is REMOVED).
- **Steps**: boot → BLE provision → `SWITCH:wifi` → wait
  `TRANSPORT:wifi_sta` → simulate a SHORT physical button press
  (serial-injected `BUTTON_SHORT_PRESS`) → `wait-serial "[SAVED]
  /photos/photo_<NNNNNN>.jpg"` (the photo task stored a photo with id M) →
  `wait-serial "PHOTO:<M>"` (the device emitted the async Status token on
  the BLE characteristic — it will not be received over Wi-Fi) → `GET
  /photos/M` (HTTP) → assert `200 image/jpeg` with the JPEG bytes (the
  durable consequence IS reachable over Wi-Fi) → `GET /status` → assert
  `current_transport: wifi_sta` unchanged AND **no `PHOTO` event surface** in
  the `DeviceStatus` payload (`DeviceStatus` carries no photo-event field —
  the revised-R3 scope is exactly this).
- **Assertions**: serial log contains `[SAVED] /photos/photo_<NNNNNN>.jpg`
  + `PHOTO:<M>` (the BLE-only token); HTTP `GET /photos/M` returns the
  JPEG bytes (durable consequence reachable over Wi-Fi); `GET /status`
  reports `current_transport: wifi_sta` and contains no photo-event field
  (one-shot `PHOTO:<id>` stays BLE-only under revised R3).

### `03_robustness_and_limits/test_switch_wifi_no_creds_revert.py`
- A `SWITCH:wifi` over BLE with no stored NVS creds fails with
  `SWITCH_FAILED:wifi` and the device stays on BLE.
- **Steps**: cold boot with no NVS creds → BLE central connects → `SWITCH:wifi`
  → `wait-serial "SWITCH_FAILED:wifi"` → `wait-serial "TRANSPORT:ble"` (still
  active).
- **Assertions**: serial log contains `SWITCH_FAILED:wifi` then
  `TRANSPORT:ble` (revert to BLE, not `idle`).

### `03_robustness_and_limits/test_switch_ble_timeout_revert.py`
- `SWITCH:ble` with no BLE central ever subscribing within 30 s reverts to
  Wi-Fi with `SWITCH_FAILED:ble`.
- **Steps**: boot → BLE provision → `SWITCH:wifi` → wait `TRANSPORT:wifi_sta`
  → `SWITCH:ble` → DO NOT simulate central subscribe → advance simulator
  clock past 30 s → `wait-serial "SWITCH_FAILED:ble"` → `wait-serial
  "TRANSPORT:wifi_sta"` (revert).
- **Assertions**: serial log contains `SWITCH_FAILED:ble` then
  `TRANSPORT:wifi_sta`.

### `03_robustness_and_limits/test_switch_reentrant_rejected.py`
- A second `SWITCH:<kind>` arriving mid-`SWITCHING` is rejected and the
  in-flight switch completes.
- **Steps**: boot → provision → first `SWITCH:wifi` → `wait-serial
  "SWITCHING:wifi"` → immediately `SWITCH:wifi` again → `wait-serial
  "SWITCH_FAILED:wifi"` (or `"SWITCH busy"` log) → `wait-serial
  "TRANSPORT:wifi_sta"` (in-flight switch completes successfully).
- **Assertions**: serial log contains `SWITCHING:wifi` then
  `SWITCH_FAILED:wifi` (or equivalent rejection log) then
  `TRANSPORT:wifi_sta`.

### `03_robustness_and_limits/test_switch_mid_capture_rejected.py`
- A `SWITCH:<kind>` arriving while a capture is in-flight is rejected with
  `SWITCH_FAILED:<kind>` (BLE) / 409 "CAPTURE_IN_PROGRESS" (HTTP) and the
  active transport is unchanged; the in-flight capture completes. (R2 #2 —
  the 409 replaces the R1 503; the HTTP 503 is now reserved for true
  switch-failure+revert.)
- **Steps**: boot → provision → `SWITCH:wifi` → wait `TRANSPORT:wifi_sta` →
  `POST /capture` → immediately `POST /transport {transport:"ble"}` mid-
  capture → assert HTTP **409** body `{"error":"CAPTURE_IN_PROGRESS"}` →
  `wait-serial "PHOTO:<id>"` (capture completes) → `GET /status` still
  reports `current_transport: wifi_sta`.
- **Assertions**: HTTP **409**; serial log contains `PHOTO:<id>`; transport
  unchanged.

### `03_robustness_and_limits/test_switch_mid_upload_rejected.py`
- **(NEW for R2 #2)** A `SWITCH:<kind>` arriving while an HTTP `POST /upload`
  is in-flight is rejected with `SWITCH_FAILED:<kind>` (BLE) / 409
  `UPLOAD_IN_PROGRESS` (HTTP) and the active transport is unchanged; the in-flight
  upload is NOT aborted and completes on SD.
- **Steps**: boot → provision → `SWITCH:wifi` → wait `TRANSPORT:wifi_sta`
  → start `POST /upload` (large octet-stream) → mid-upload issue
  `POST /transport {transport:"ble"}` → assert HTTP **409** body
  `{"error":"UPLOAD_IN_PROGRESS"}` → wait for the `/upload` request to
  complete (`200 UploadResult {filename, size}`) → `GET /status` still
  reports `current_transport: wifi_sta` (transport unchanged).
- **Assertions**: HTTP 409 with body `{"error":"UPLOAD_IN_PROGRESS"}`; the
  in-flight `/upload` returns 200 with the full size; transport unchanged.

### `03_robustness_and_limits/test_polled_logs_drop_oldest.py`
- Generating more log lines than the 4 KB ring holds (with no consumer
  draining) drops the oldest entries; the `droppedLines` WARNING is emitted
  on the serial log, and a subsequent `GET /logs` returns only the entries
  still in the ring (the dropped ones absent).
- **Steps**: boot → BLE provision → `SWITCH:wifi` → wait `TRANSPORT:wifi_sta`
  → spam `PING` ×N (N >> ring capacity) without polling `/logs` → wait-serial
  `"droppedLines"` WARNING → `GET /logs?since=0&limit=500` → assert the
  page omits the earliest spammed entries (they were dropped) and contains
  the most recent ones.
- **Assertions**: serial log contains a `droppedLines` WARNING; the polled
  `LogsPage` is shorter than N entries and contains the most-recent entries.

## 7. Examples

> Relevant ESP32 project examples under `esp32-s3/examples/` that inspire /
> validate this feature. Each is a path + one-line description.

- `esp32-s3/examples/Esp32-CamWebsocket/` — ESP32-CAM with Wi-Fi + WebSocket
  JPEG streaming: shows Wi-Fi stack + camera coexisting on the same module
  and the JPEG-frame buffer management pattern this feature reuses for HTTP
  parity of `CAPTURE`.
- `esp32-s3/examples/arduino-esp32/` — Arduino-ESP32 library examples
  (including `WiFi` access-point + station, `HTTPClient`/`WebServer`): the
  baseline reference for the `WifiManager::startSoftAP()` /
  `beginConnect()` / `httpServer` paths this feature extends with HTTP
  parity routes.
- `esp32-s3/examples/Esp32-OV3660-Camera/` — OV3660 camera module example
  with JPEG capture + framebuffer release: matches the
  `camera::capture()` / `camera::release()` discipline the Core-1
  `photo_capture` task uses (§4.5) and which `POST /capture` will reuse.
- `esp32-s3/examples/ESP32-S3_work/` — ESP32-S3-specific example set
  (FreeRTOS task pinning, BLE + Wi-Fi coexistence demos): reference for the
  `xTaskCreatePinnedToCore(...) core=0/1` pattern the WIP already uses for
  Core-0 co-location (§4.5) and that this feature's polled-logs /
  log-flush tasks inherit.
- `esp32-s3/examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3/` — Freenove
  ESP32-S3 starter-kit examples (BLE + Wi-Fi sketches): baseline for the
  `NimBLEDevice::init()` / `advertising` / `WiFi.mode()` coexistence
  sequence this feature's `SWITCH:ble|wifi` runs on top of.
- `esp32-s3/examples/arduino-esp32/libraries/HttpClient/` — Arduino
  `HttpClient` example: reference for the request/response shape the polled
  `GET /logs?since&limit` handler returns (`LogsPage`) — a bounded, single-
  round-trip JSON response rather than a long-lived stream.