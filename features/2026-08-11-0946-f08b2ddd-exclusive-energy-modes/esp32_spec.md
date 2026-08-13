---
spec: esp32
status: agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict
Feasible with minimal firmware scope — no objections. The feature reuses the
committed `core-affinity-split` switch machinery unchanged (wire tokens
`SWITCH:<kind>` / `SWITCHING:<kind>` / `SWITCH_FAILED:<kind>` /
`TRANSPORT:<kind>`, `POST /transport`, `START_AP`) and reduces to four
firmware changes (F1–F4 below): invert one teardown gate, delete one
heuristic, reroute the long-press handler, and add two greppable log lines.
Design HITL-approved 2026-08-11; the exclusivity invariant is *simpler* than
the mixed model it replaces (less state, fewer latches, no coex-gated
heuristics).

Key risk (accepted): a boot with stored STA credentials now deinits NimBLE
seconds into boot. That was previously documented as a one-way-door hazard;
under this feature it is the *design* — boot rejoin success means High
energy, and the escape hatches are enumerated in §4 (Boot policy resolution).

## 2. Active Objections
None.

## 3. Resolved Objections
None raised — the contract was validated before this spec was authored
(feature.md `status: validated`, HITL-approved implementation plan).

## 4. Implementation Plan

### 4.1 The exclusivity invariant (normative, firmware side)
Exactly one radio stack owns the command surface at a time:

- While any Wi-Fi transport is active (`wifi_sta` / `wifi_ap` /
  `wifi_hotspot`), BLE is **fully torn down** — `bleConnectivity::teardown()`
  runs `NimBLEDevice::deinit(true)`, so no central can connect and no GATT
  surface exists. The only command surface is HTTP.
- While BLE is active (or the device is `idle`), the HTTP surface is down
  (`httpServer::stop()` + `mdnsManager::stop()` + Wi-Fi disconnect).
- A short overlap is allowed **only while a switch is establishing the new
  link** (the `PendingSwitch::BleWaiting` window, and the notify-flush window
  inside `teardown()` — see §4.6).

Technical rationale (empirical, hardware-observed; previously recorded in the
deleted `SOFTAP_BLE_HANDOFF_GRACE_MS` comment and now preserved in the
`finalizeWifiBringUp()` comment in `src/main.cpp`): with a BLE central
connected and the SoftAP up, RF coexistence time-slices the single shared
2.4 GHz radio and TCP through the AP mostly blackholes — 0–1 HTTP requests
served in ~40 s. The mixed "50/50" model therefore never actually delivered
both transports at once; the invariant makes the real behavior the contract.

### 4.2 F1 — Invert the 50/50 teardown gate (`src/main.cpp`)
`finalizeWifiBringUp()` is the shared success path for **every** Wi-Fi
bring-up (boot rejoin, BLE `CONNECT:`, `START_AP`, `HOTSPOT:`, `SWITCH:wifi`,
and the `BleReverting` emergency recovery). Before: BLE was torn down only
when the bring-up completed an explicit `SWITCH:wifi`
(`isTeardownSwitch && isWifiTransport(...)`). After: teardown runs on every
successful bring-up —

```cpp
if (isWifiTransport(s_activeTransport)) {
    LOG_INFO(TAG_SYS, "wifi active: BLE torn down (exclusive)");
    bleConnectivity::teardown();
}
```

- The `isTeardownSwitch` parameter and its sampling in
  `completeConnectSuccess()` are removed (no other call site passed it).
- `BleReverting` is deliberately **included**: the revert lands on Wi-Fi, so
  BLE goes down with everything else. Safe because `teardown()` is idempotent
  (`lib/BleConnectivity/BleConnectivity.cpp` — early-returns on
  `!s_initialized`, suppresses the onDisconnect Wi-Fi-teardown side effect via
  `s_inTeardown`, and resets `s_initialized` so a later `init()` rebuilds the
  GATT server).
- The log line `wifi active: BLE torn down (exclusive)` is exact and
  greppable — the Maestro/e2e serial assertions key on it.
- The 40-line boot-hazard comment was rewritten: boot rejoin success now MEANS
  High mode (device reachable at `http://baby.local` via mDNS); ways back to
  Low are `POST /transport {"transport":"ble"}`, the SoftAP teardown path
  (§4.3/§4.5), the long-press escape hatch (§4.4), and — after an unrecovered
  STA loss — idle-timeout deep sleep whose next wake advertises BLE.

### 4.3 F2 — Delete the heuristic SoftAP→BLE handoff (`src/main.cpp`, `include/Config.h`)
The handoff existed to approximate exclusivity *heuristically* (tear BLE down
once the phone was "proven" on the AP: station associated + HTTP served, or
association held through a grace period). F1 makes it dead code — BLE is
already down by the time any station can associate. Removed:

- `processSoftApBleHandoff()` and its loop() call.
- The four session latches `s_apStationAssociatedSeen` /
  `s_apStationAssociatedAtMs` / `s_apHttpActivitySeen` /
  `s_apBleTornDownForSession`, their declaration comment block, and their
  resets in `finalizeWifiBringUp()`'s AP case and `shutdownSoftApSurface()`.
- The `s_apHttpActivitySeen` latch write in `noteHttpActivity()` — the
  AP-lifetime feeding (`wifiManager::noteApActivity()`) is **kept**; it
  drives `SOFTAP_IDLE_TIMEOUT_MS`, not the handoff.
- `cfg::SOFTAP_BLE_HANDOFF_GRACE_MS` (Config.h). Its coex-blackhole knowledge
  is preserved in the `finalizeWifiBringUp()` comment (§4.1 above).
- `shutdownSoftApSurface()`'s `lastActivityMs` reset was keyed on
  `s_apBleTornDownForSession`; with the latch gone the answer is always
  "yes, BLE was torn down for this session", so the reset is now
  **unconditional** and documented: no BLE PING could keep `lastActivityMs`
  fresh during the Wi-Fi session, and without the reset
  `millis()-lastActivityMs >= SOFTAP_IDLE_TIMEOUT_MS >= IDLE_TIMEOUT_MS`
  the instant the `apBusy` guard lifts — the device would deep-sleep on the
  next tick instead of granting the app one `IDLE_TIMEOUT_MS` window to
  reconnect over the restored BLE advertising. The `apBusy` comment in
  `loop()` was updated to match (it previously asserted the reset never
  happens).

Deliberately **KEPT** (not part of the deletion):
- All BLE/Wi-Fi coex tuning: `BLE_WIFI_COEX_CONN_INTERVAL_MIN/MAX`,
  `BLE_WIFI_COEX_LATENCY`, `BLE_CONN_SUPERVISION_TIMEOUT`, the
  `preferBleCoex()/restoreCoex()` dance around scans. The coex window still
  exists during bring-up/notify-flush overlap.
- The 30 s `BLE_SWITCH_WAIT_LINK_READY_MS` revert ladder (SWITCH:ble →
  bounded LINK_READY wait → up to 3 STA rejoins → SoftAP emergency recovery).
  A failed switch must never strand the user; the ladder is the "device
  reverts per the existing switch contract" guarantee in feature.md.
- `SOFTAP_IDLE_TIMEOUT_MS` (160 s) and `SOFTAP_TEARDOWN_GRACE_MS` (2 s) —
  the AP's own lifetime and flush window, unrelated to the handoff.

### 4.4 F3 — Long-press = force Low (`src/main.cpp`)
The awake-path long-press handler (`handleButtonWhileAwake()`) previously
called `bleConnectivity::startAdvertising()` without touching Wi-Fi — a mixed
state under the invariant, and a silent no-op post-teardown
(`startAdvertising()` refuses when `!s_initialized`). Now:

- When `isWifiTransport(s_activeTransport)`: route through
  `handleTransportSwitchRequest("ble")` — the exact internal path
  `POST /transport {"transport":"ble"}` uses. For a SoftAP with no central
  that takes the graceful `s_pendingApStop` surface teardown (grace window →
  `shutdownSoftApSurface()` restores advertising immediately, no ladder);
  for STA/HOTSPOT it runs `PendingSwitch::BleWaiting` (Wi-Fi teardown,
  `bleConnectivity::init()` + `startAdvertising()`, bounded LINK_READY wait).
  A busy rejection (capture/upload/switch in flight) is logged and does not
  abort the in-flight work — same contract as the HTTP/BLE entry points.
- When already BLE/`idle`: today's behavior is kept unchanged.
- Context safety, verified: the handler runs on loopTask (button poll in
  `loop()`), the same context `WebServer::handleClient` invokes the HTTP
  handler from — it may set `s_pendingSwitch` / queue Wi-Fi ops directly.
  Only the NimBLE host task is forbidden from doing radio work inline, and
  this path never runs there. No ISR involvement (polled button, no ISR).
- Accepted semantics: on the STA path, if no central subscribes within
  `BLE_SWITCH_WAIT_LINK_READY_MS` the existing ladder reverts to Wi-Fi (kept
  by design, §4.3) — the physical escape hatch gives the user a 30 s window
  to open the app, and can be pressed again.

### 4.5 F4 — Fallback log line + vestigial comments (`src/main.cpp`)
- `shutdownSoftApSurface()` now logs the exact, greppable line
  `SoftAP down: BLE advertising restored (low energy fallback)` where
  advertising is restored (the AP-idle-timeout return to Low that feature.md
  requires the app to reflect).
- `processBleCentralDisconnect()` / `abortWifiIfCentralGone()` comments now
  state they are **defensive-only**: under exclusivity a live BLE central
  cannot coexist with active Wi-Fi (torn down at bring-up, and `teardown()`'s
  own disconnect is suppressed via `s_inTeardown`), so these fire only in the
  establishing window — the central leaves while a `CONNECT:`/`START_AP` is
  still in flight, before `finalizeWifiBringUp()` runs. Behavior unchanged.

### 4.6 Notify-flush-before-teardown ordering
The success notifies (`CONNECTED:<mode>`, `WIFI_READY:<ip>`,
`TRANSPORT:wifi_*`) are queued in `finalizeWifiBringUp()` **before** the
teardown call at its bottom. This ordering is load-bearing: NimBLE `notify()`
is fire-and-forget (the controller ships the PDU on the next connection
event, up to `(1 + BLE_WIFI_COEX_LATENCY) * intervalMax = 1000 ms` away), and
`teardown()` provides the delivery window — `BLE_TEARDOWN_QUIESCE_MS` (300 ms
notifier quiesce) followed by `BLE_NOTIFY_FLUSH_MS` (1200 ms flush) before
`NimBLEDevice::deinit(true)` frees the characteristics. Emitting after the
teardown (or deinit-ing directly) would silently drop all three tokens and
the app would never learn the IP or the transport transition.

### 4.7 Boot policy resolution
- `provisioning_strategy = rejoin_first` (default) with stored credentials:
  boot rejoin runs; on success the device is High energy (BLE deinit'd,
  `http://baby.local` reachable). **Low does not persist across a reboot** —
  accepted trade-off (feature.md §5); the app reconciles via
  `GET /status`.`current_transport` / mDNS discovery and can `POST /transport`
  back to `ble`.
- No stored credentials, or rejoin fails: BootScan / advertising-only —
  device is Low energy, BLE up, HTTP down. Unchanged.
- `scan_first`: BootScan only → Low energy until provisioned. Unchanged.
- Long-press wake (2 min advertising window) and short-press wake behavior
  are unchanged; a rejoin completing during a session still applies F1
  uniformly (success ⇒ High).

### 4.8 Files / memory / pins summary
- Files changed: `esp32-s3/src/main.cpp` (F1–F4),
  `esp32-s3/include/Config.h` (F2 constant removal). No library, contract,
  or wire-token changes; `lib/BleConnectivity/BleConnectivity.cpp` §
  `teardown()` reused as-is.
- GATT / HTTP surface: unchanged — same UUIDs (`cfg::BLE_SERVICE_BABY_CONTROL`
  et al.), same `/transport`, `/capture`, `/photos/{id}`, `/status` endpoints.
- Data & memory: net *reduction* — four static latches and one function
  removed; no new buffers or tasks. RAM budget untouched. Deinit-ing NimBLE
  while Wi-Fi serves HTTP frees the BLE host/controller heap for the JPEG
  serving path (strictly better than the mixed model).
- Pins: none touched. Button stays GPIO 0 (RTC-capable, EXT1 wake);
  camera/SD_MMC/RGB assignments unaffected.
- Power: exclusive-radio operation draws less than mixed operation; no new
  continuous-draw source. Deep-sleep paths unchanged.

### Examples
- `esp32-s3/examples/Esp32-CamWebsocket` — the Wi-Fi-only serving posture
  High energy mode now matches: camera capture + HTTP/WebSocket delivery over
  a single active Wi-Fi stack, no concurrent BLE. Its heap behavior is the
  reference point for why deinit-ing NimBLE during photo serving is a win.
- `esp32-s3/examples/arduino-esp32` (framework reference) — `WiFi.onEvent`
  AP station events feeding `noteApActivity()` (the kept AP-lifetime signal),
  and `WiFiSTAClass` connect/timeout semantics behind the kept
  `WIFI_CONNECT_TIMEOUT_MS` ladder.
- `esp32-s3/examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3` — board
  pin-mux ground truth confirming no pin changes were needed for this
  feature.

## 5. Commit Plan
1. `feat(transport): exclusive BLE teardown on wifi up` — F1: drop the
   `isTeardownSwitch` gate/plumbing so every successful Wi-Fi bring-up
   retires BLE; rewrite the boot-hazard comment; add the
   `wifi active: BLE torn down (exclusive)` serial key.
2. `feat(transport): remove SoftAP-BLE handoff heuristic` — F2: delete
   `processSoftApBleHandoff()`, its four latches and feeders,
   `SOFTAP_BLE_HANDOFF_GRACE_MS`; make the post-AP `lastActivityMs` reset
   unconditional; update the `apBusy` comment.
3. `feat(button): long press forces low energy mode` — F3: route the awake
   long-press through `handleTransportSwitchRequest("ble")` when a Wi-Fi
   transport is active; keep today's behavior on BLE/idle.
4. `feat(transport): low-energy fallback serial key` — F4: exact
   `SoftAP down: BLE advertising restored (low energy fallback)` log line +
   defensive-only comments on the central-gone helpers.

After all commits: `./test.sh all`; results recorded as `tested:` lines in
`negotiation.log` (orchestrator runs the build; `pio run -e wokwi` first).

## 6. E2E Test Plan
Authored later by the e2e agent (test ownership is theirs); intentions below.

Unit (Unity host, `esp32-s3/tests/unit/`):
- SWITCH parser tests — `bleCommandParser::parse` on `SWITCH:ble`,
  `SWITCH:wifi`, `SWITCH:` (empty kind), `SWITCH:bogus`, case sensitivity;
  asserts `CommandType::SWITCH` + `value` passthrough (kind validation is the
  handler's job). No firmware behavior change to the parser — these lock the
  wire form the feature depends on.

### 02_nominal_capture/test_startap_tears_ble.py
- **User Story**: switching to High energy via the device hotspot fully
  retires BLE (exclusivity invariant, feature.md AC #3/#6).
- **Steps**: wait-serial "Setup complete"/boot banner → BLE `START_AP` →
  wait-serial "TRANSPORT:wifi_ap".
- **Assertions**: `wifi active: BLE torn down (exclusive)` and
  `BLE torn down after transport switch` in serial log, ordered AFTER
  `CONNECTED:`/`WIFI_READY:` emission.

### 02_nominal_capture/test_softap_idle_restores_ble.py
- **User Story**: hotspot idle timeout returns the device to Low energy and
  the app can find it advertising again (feature.md AC #8).
- **Steps**: bring the AP up (as above) → no HTTP traffic → wait past
  `SOFTAP_IDLE_TIMEOUT_MS` (use `-DSOFTAP_IDLE_TIMEOUT_MS_DEFAULT=<small>`
  e2e build override) → wait-serial teardown.
- **Assertions**: "SoftAP teardown armed (SoftAP idle timeout)" then
  `SoftAP down: BLE advertising restored (low energy fallback)`; device does
  NOT deep-sleep in the same tick (the unconditional `lastActivityMs` reset).

### 03_robustness_and_limits/test_switch_ble_long_press.py (and existing test_switch_* coverage)
- **User Story**: long press forces Low energy even while Wi-Fi is active
  (feature.md AC #9); existing `test_switch_*` scenarios (no-op ack, busy
  rejection, re-entrancy, LINK_READY timeout revert ladder) must still pass
  unchanged — the ladder is kept, not modified.
- **Steps**: reach TRANSPORT:wifi_ap → press btn1 > `BUTTON_LONG_PRESS_MS`
  (2000 ms) → wait-serial.
- **Assertions**: "Long press: forcing Low energy (BLE) from wifi_ap" →
  `SoftAP down: BLE advertising restored (low energy fallback)`; on the STA
  variant, "switch ble START" and the ladder logs.
