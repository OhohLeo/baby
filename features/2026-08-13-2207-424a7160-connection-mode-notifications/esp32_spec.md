---
spec: esp32
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

**Feasible, and small.** The firmware side of this feature is one new HTTP route plus a
corrective contract edit. Every mechanism it needs already exists and is already exercised
by the BLE path:

- The sleep sequence (`enterDeepSleepWithNotice()`, `src/main.cpp:1983-1988`) is written,
  tested and reachable today from the BLE `SLEEP` opcode.
- The deferred-shutdown request (`ShutdownRequest::SleepWithNotice`, `src/main.cpp:57-62`)
  is exactly the seam an HTTP handler needs, and it exists precisely so a *callback* never
  tears down the stack it is running inside.
- The injected-backend pattern for HTTP routes (`TransportSwitchHandler`,
  `CaptureHandler`, `lib/HttpServer/HttpServer.h:42-65`) gives a route in the library a
  way to reach `src/main.cpp` state without an `extern` — mandatory here, because
  PlatformIO does not compile `src/` into `pio test`.

The four connection modes introduce **no new device-side concept**. The device already
distinguishes `ble` / `wifi_ap` / `wifi_sta` and reports them; "direct" and "network" are
app-side names for two states it already enters via `START_AP` and `SWITCH:wifi`
respectively. Nothing in the firmware needs to know the modes exist.

**Two findings worth recording:**

1. `POST /sleep` is already fully specified in `/contracts/http/openapi.yaml:376-402` with
   the `SleepResult` schema at `:745-758`, but **no handler was ever registered**
   (`lib/HttpServer/HttpServer.cpp:417-427`). The contract has been describing an endpoint
   the device answers 404 to. This feature closes that gap; the contract itself needs no
   change for sleep.
2. The declared log-line shape in `/contracts/http/openapi.yaml:814-847` (`LogStreamEvent`)
   sets `additionalProperties: false` with `required: [level, tag, msg, time, v]`, but
   `lib/Logger/Logger.cpp:115-119` emits `name`, `hostname` and `pid` as well. A strict
   validator rejects genuine device output. This is a contract bug, not a firmware bug —
   the firmware format is the one both the BLE profile and the app agree on. Fix the
   schema, not the emitter.

## 2. Active Objections

None.

## 3. Resolved Objections

None raised.

## 4. Implementation Plan

### Files / modules
| File | Change |
| --- | --- |
| `esp32-s3/lib/HttpServer/HttpServer.h` | Declare `SleepHandler` + `setSleepHandler()`, following the `CaptureHandler` precedent at `:59-65`. |
| `esp32-s3/lib/HttpServer/HttpServer.cpp` | Add `handleSleep()`; register `pServer->on("/sleep", HTTP_POST, handleSleep)` in `start()`. |
| `esp32-s3/src/main.cpp` | Add `handleHttpSleepRequest()` backend; inject it beside the other three setters at `:1671-1677`. |
| `contracts/http/openapi.yaml` | Relax `LogStreamEvent.additionalProperties` / declare `name`, `hostname`, `pid`. No change to `/sleep`. |
| `esp32-s3/tests/unit/test_http_server/` | Unity coverage for the new outcome mapping. |

### HTTP surface
`POST /sleep` — already pinned by `/contracts/http/openapi.yaml:376-402`:
- **200** `{"status":"sleeping"}` (`SleepResult`, `:745-758`) — sleep sequence started.
- **500** `Error` — could not begin.

No request body. Following `handlePostCapture` (`HttpServer.cpp:368-395`), the route maps
an injected backend's outcome onto those codes and decides no policy itself:

```cpp
enum class SleepOutcome : uint8_t { Accepted, Refused };
using SleepHandler = SleepOutcome (*)();
```

`s_sleepHandler == nullptr` → 500, matching how the other routes degrade when their
backend is not injected (`:370-373`).

### Execution flow

```
loopTask: WebServer::handleClient()
  └─ handleSleep()
       ├─ noteActivity()                     // same first line as every other handler
       ├─ s_sleepHandler == nullptr ? 500 : ─┐
       │                                      │
       │   main.cpp::handleHttpSleepRequest() │
       │     └─ s_shutdownRequest = ShutdownRequest::SleepWithNotice
       │        return SleepOutcome::Accepted
       │                                      │
       ├─ pServer->send(200, …, {"status":"sleeping"})   ◄── RESPOND FIRST
       └─ return

loop() (same tick or the next)
  └─ switch (s_shutdownRequest) case SleepWithNotice:
       └─ enterDeepSleepWithNotice()          // magenta fade, GOING_TO_SLEEP, flush, sleep
```

**Why respond before requesting, not after:** `esp_deep_sleep_start()` never returns, and
`enterDeepSleepWithNotice()` tears the radios down. If the shutdown ran before
`pServer->send()`, the 200 would never reach the wire and the app could not distinguish
"accepted" from "device fell over". Setting the request flag is cheap and non-blocking, so
ordering it before the send costs nothing — but the *send* must complete first regardless.

**Why not sleep inside the handler:** the comment at `src/main.cpp:50-56` spells out the
rule for BLE callbacks — freeing the stack from inside its own callback is a
use-after-free. The same applies here: `handleSleep` runs inside `WebServer::handleClient`,
which still owns the client socket and the response buffer. Funnelling through `loop()`
also preserves the structural exactly-once guarantee that comment relies on.

### The SoftAP suppression — no bypass needed
`feature.md` §5 asked whether an explicit sleep request must bypass the device's
"stay awake while a hotspot is up" rule. **It already does, for free.** The
`s_shutdownRequest` switch at `src/main.cpp:2018-2029` runs *before* the `apBusy` /
`mscBusy` idle gate at `:2046-2059`. That gate only guards the *inactivity-timeout* path.
An explicit request short-circuits it and `return`s out of `loop()`.

This is the correct behaviour and worth stating: the request arrives over the very AP that
would otherwise suppress sleep, so honouring the suppression would make the endpoint
unreachable in exactly the situation it exists for.

One real interaction remains: `usbMsc::isMscActive()`. Cutting power while a USB host has
the volume mounted with a dirty FAT cache is the corruption path the gate at `:2052-2054`
exists to prevent, and that concern does not evaporate because the request was explicit.
**Decision: `handleHttpSleepRequest()` returns `Refused` (→ 500) when `usbMsc::isMscActive()`.**
The BLE `SLEEP` path does not currently make this check; leaving that asymmetry alone is
deliberate — widening it is out of scope and `USB_MSC=1` is not a default build.

### Data & memory
Negligible. One function pointer (4 B), one enum, one small `JsonDocument` in the handler
— the same stack shape as `handlePostCapture`. Nothing added to RTC memory, nothing to the
BLE or Wi-Fi buffers. Far inside the 512 KB budget.

### Pin configuration
Unchanged. The EXT1 wake source (GPIO 0) and the pre-sleep flush window
(`cfg::SLEEP_NOTIFY_FLUSH_MS`, 200 ms) are inherited from
`ble-heartbeat-deep-sleep-status` and untouched.

### `GOING_TO_SLEEP` on the Wi-Fi path — verified safe, no change needed
`enterDeepSleepWithNotice()` calls `bleConnectivity::notifyStatus(BLE_PAYLOAD_GOING_TO_SLEEP)`
(`src/main.cpp:1986`). Under the exclusivity invariant BLE is fully torn down whenever a
Wi-Fi transport is active, so on this path there is no subscriber.

**Checked during implementation: it is already a safe no-op.**
`lib/BleConnectivity/BleConnectivity.cpp` guards on both a `NotifyGate` and
`pStatusChar == nullptr` before touching the characteristic. The sleep sequence therefore
stays single-shaped for both entry points, with no branch on which one asked.

### `contracts/mockoon-env.json` — deliberately NOT extended
The stub was planned, then dropped on inspection: that file only carries `GET /health`,
`GET /status`, `GET /revisions` and `POST /upload`. Neither `/bluetooth` (né `/transport`) nor `/capture` has
an entry, and both work — the web E2E stack drives its HTTP surface from the Prism mock of
`openapi.yaml` plus the hand-written page stub in
`ui/tests/e2e/web/tests/helpers/provisioning-stub.ts`. Adding `/sleep` there alone would
imply a role the file does not have.

### Tests
`esp32-s3/tests/unit/test_http_server/`:
- `handleSleep` with no injected backend → 500.
- Backend returning `Accepted` → 200 with body exactly `{"status":"sleeping"}`.
- Backend returning `Refused` → 500.
- The route is registered (present in the `start()` table).

Run `./test.sh all` (build + `pio check`, the CI gate) after implementation.

### Amendment — button gestures, scanning, and the idle timer

Added after the original scope was implemented, from hardware use: a single press was
observed raising both radios. Everything below is in `src/main.cpp` unless stated.

**A1 — long-press threshold 2000 → 3000 ms** (`include/Config.h`, `BUTTON_LONG_PRESS_MS`).
`ButtonPress::poll` compares `>=` and latches `Fired`, so "3 s or longer" is already the
semantics; only the constant moves. Two knock-ons worth stating: `classifyWakePress()`
busy-polls up to this budget at the very top of `setup()`, so a long-press boot is now 1 s
slower before anything else runs; and the existing threshold unit tests inject their own
value via `setThresholdMsForTest`, so none of them would have noticed. A new test asserts
the shipped constant and the sticky `>=` behaviour directly.

**A2 — the two gestures are resolved once, above the radio bring-up.** `longPressWake` was
computed inline next to the boot Wi-Fi policy; it and a new `shortPressWake` are now
resolved right after `classifyWakePress()` and guarded `#if !WOKWI` in one place, because
three separate decisions read them and must not disagree. The sim has no button, so both
are compile-time `false` there and it keeps taking the cold-boot path.

**A3 — short press is radio-silent and sleeps immediately.**
- `bleConnectivity::startAdvertising()` + `rgbLed::onBleAdvertisingStart()` are skipped
  when `shortPressWake`.
- After `requestCapture(waitForDone=true)` returns (synchronous — the frame is on the card),
  the `PhotoWake` arm sets the LED dark, calls `waitForButtonRelease()` and
  `enterDeepSleep()`. The release wait is NOT optional: re-arming EXT1 (`ANY_LOW`) with the
  button still held wakes the device again immediately, forever.
- Suppressed by `cfg::SLEEP_DISABLED` (the `BABY_NO_SLEEP` bench seam) and by
  `usbMsc::isMscActive()` — cutting power under a mounted volume with a dirty FAT cache is
  the corruption path we can actually control. Both log why and fall through to the normal
  awake path.
- `handleButtonWhileAwake()` is untouched: an awake short press was already capture-only,
  and it must stay awake.

**A4 — there is no boot Wi-Fi policy at all.** Superseded by D below: the block at
`main.cpp:1740-1764` is deleted outright rather than narrowed to cold boot, so `setup()`
queues no radio work on any reset cause. `longPressWake` disappeared with it — a long press
asks for Bluetooth, which is now what every boot does anyway, leaving `shortPressWake` as
the only gesture that changes anything.

**A5 — no automatic scanning anywhere.** `PendingWifiOp::BootScan` is deleted along with
its two producers: the `SCAN_FIRST` boot branch, and the `BootRejoin` → `BootScan` fallback
in `failActiveWifiOp()` (which was the big one — it ran a full scan on every wake of a
device that had merely drifted out of range). `failActiveWifiOp` now emits `WIFI_FAILED`
and stops; that notify is how the app learns to offer a scan. Arms in `startQueuedWifiOp`,
`pollActiveWifiOp` and the `s_activeWifiOp != BootScan` guard go with it.
`ProvisioningStrategy::SCAN_FIRST` is still read from NVS and still written by the app — it
simply schedules nothing at boot now. **`PendingWifiOp::ScanWifi` and the whole BLE
`SCAN_WIFI` → `NETWORKS:<csv>` path are untouched**; no contract change.

**A6 — an established link is never idled out.** New `linkEstablished` predicate,
`bleConnectivity::isCentralConnected() || isWifiTransport(s_activeTransport)`, added to
BOTH sleep branches in `loop()`:
- the `IDLE_TIMEOUT_MS` branch, so a connected-but-quiet phone is not disconnected out from
  under itself;
- the `LongPressWindow` branch, which is the half the existing command-promotion path
  missed — `PING` never promotes, so a central that connected and only heartbeated was
  still dropped at the 120 s mark. The window bounds *waiting for someone to connect*; once
  they have, it has done its job.

> **Objection, recorded and overruled by the requester.** A6 removes the last automatic
> power backstop for a connected device: with a central attached and no explicit `SLEEP` /
> `POST /sleep` / `TRANSFER_COMPLETE`, nothing in the firmware will ever power it down. A
> phone that connects and is pocketed flattens the battery. Implemented as asked; carried
> in `feature.md` §5.

### Amendment 2 — the device remembers nothing about a connection

From the bench: after the first amendment shipped, a power-on boot still rejoined the
stored network and spent ~7 s failing `AUTH_EXPIRE` against credentials that had gone
stale. Stale state was hiding a credential problem behind what looked like a flaky radio.

**D1 — never write credentials.** `saveCredentials` is deleted from `WifiManager.cpp`
(was `:320-334`) with its single caller in `completeConnectSuccess` and the
`s_saveCredsOnSuccess` latch that gated it. Only `CONNECT:` and `HOTSPOT:` ever set that
latch, and neither needs it: both already hand their SSID and password straight to
`beginConnect()` → `WiFi.begin()`, and NVS was only ever touched *after* success.

**D2 — never read them.** `loadCredentials` and `hasStoredCredentials` go too, along with
`NVS_WIFI_SSID_KEY` / `NVS_WIFI_PASS_KEY` in `Config.h`. **`Preferences`, the `wifi_creds`
namespace and every `prov_strat` function stay** — the provisioning-strategy pref shares
that namespace and is still served by `GET_PREF` / `SET_PREF`. The namespace name is now
historical, and says so.

**D3 — `PendingWifiOp::BootRejoin` is retired.** It was defined as "load NVS creds →
connect", so with nothing stored it could only ever fail. Its consumers:

| Site | After |
| --- | --- |
| boot | gone with A4 |
| `SWITCH:wifi` over BLE | refused immediately with `SWITCH_FAILED:wifi`, no `SWITCHING:`, no state change |
| `POST /transport {"transport":"wifi"}` | returns `Failed` directly *(route replaced by the bodiless `POST /bluetooth` in Amendment 6 — no Wi-Fi target exists over HTTP any more)* |
| `SWITCH:ble` revert | raises SoftAP straight away; the 3 STA rejoins it used to try could not succeed, and `s_switchBleRevertAttempts` went with them |

Both refusals log "Wi-Fi needs credentials, send CONNECT:" so the serial trace explains
itself. `Connect`, `Hotspot`, `StartAp` and `ScanWifi` are untouched — `CONNECT:`,
`HOTSPOT:`, `START_AP` and `SCAN_WIFI` all work exactly as before.

**No contract change.** `SWITCH:<kind>` never said where credentials come from, and the
unknown-`<kind>` branch already establishes `SWITCH_FAILED:<kind>` with no preceding
`SWITCHING:` and no state change — which is the precedent the refusal follows. The only
edit to `gatt-profile.yaml` is dropping the now-inaccurate word `boot-rejoin` from the
non-normative list of things that end a BLE session.

**Consequence:** a provisioned camera is unreachable over Wi-Fi after a power cut until the
app provisions it again. That is the point. `feature.md` §5 records it, and records that it
is a "for now" decision.

**Verification.** `pio run -e realhw` SUCCESS; `pio check` 0 HIGH (17 medium / 1 low, all
pre-existing style rules). The new unit test compiles under `pio test -e realhw`. A1–A4, A6
and all of D are only observable on real hardware — `classifyWakePress()` is compiled out on
Wokwi — so they need the board to be witnessed.

### Amendment 3 — no-memory completion: driver-level scrub, strategy removal, revert-to-origin

Amendment 2 deleted the C++-level credential store but left three leftovers, and the
"failed mode change returns the device to the mode it started in" requirement was only
honoured for a SoftAP origin. This amendment closes all of it.

**E1 — the Arduino driver no longer remembers either.** `WiFi.persistent(false)` is now
called at both radio entry points (`beginConnect`, `startSoftAP`) — without it the vendored
core wrote every `WiFi.begin()` SSID/PSK into the `nvs.net80211` partition regardless of
D1/D2, so the deletion had not actually achieved "nothing survives a power cycle".
`WiFi.setAutoReconnect(false)` follows `WiFi.begin()`: a dropped link is reported and stays
down until the app asks again. **Accepted residue:** the driver retries a failed FIRST
association once, unconditionally (`first_connect` in the vendored `STA.cpp`); it lands
inside our own `WIFI_CONNECT_TIMEOUT_MS` window, so the app still sees one piloted attempt
with one terminal outcome. Every `WiFi.disconnect()` now passes `eraseap=true` —
belt-and-braces that scrubs any record a pre-no-memory firmware left on a device flashed
over the old build.

**E2 — `provisioning_strategy` is removed end-to-end**, superseding D2's "the `prov_strat`
functions stay": with no stored network there is nothing for a strategy to choose between.
Gone: the `wifi_creds` NVS namespace and strategy keys (`Config.h`), the
`ProvisioningStrategy` API (`WifiManager`), `GET_PREF`/`SET_PREF` parsing (now UNKNOWN) and
`notifyPref`/`PREF:` (`BleConnectivity`), the `SET_PREF` deferral in `main.cpp`, the
`/prefs` routes and the `/status` field (`HttpServer`). This IS a contract change (unlike
D3): `openapi.yaml` loses `/prefs` + `DeviceStatus.provisioning_strategy`,
`gatt-profile.yaml` loses the PREF vocabulary and documents both the `SWITCH:wifi` refusal
and the revert ladder below. The app never read any of it (`DeviceStatusSchema` strips
unknown keys).

**E3 — revert-to-origin ladder** replaces D3's "raises SoftAP straight away". RAM-only
session state (never persisted — the no-memory boundary is the power cycle):
`s_sessionWifiSsid/Password/Mode` snapshot the last successful STA/HOTSPOT join (captured
in `completeConnectSuccess` before the pending slot is wiped), and `s_switchOriginMode`
records where a `SWITCH:ble` started. On the LINK_READY timeout the ladder runs, bounded
by `RevertStage`: origin rejoin from the snapshot (STA/HOTSPOT origin, at most once) →
SoftAP recovery (SoftAP origin, missing snapshot, or failed rejoin; at most once) →
terminal `SWITCH_FAILED:ble` with BLE left advertising. The old arm's second failure ended
silently; the terminal notify is new and deliberate. `PendingSwitch::Wifi` — unreachable
since D3 — is deleted outright.

**Verification.** `pio run -e realhw` SUCCESS after E1–E3. Unit: strategy tests deleted,
`GET_PREF`/`SET_PREF` now pinned as UNKNOWN. E2E: see the two new §6 entries below.

### Amendment 4 — every wake raises Bluetooth; a connected client never sleeps

From the bench, two regressions reported by the requester: "the push button does not work
any more" and "when the device is connected to a client, it must not go into deep sleep".

**F1 — A3 carried a hard defect, found while diagnosing the dead button.** The short-press
sleep path called `enterDeepSleep()` directly, but `configureExt1Wakeup()`'s only call site
was inside `shutdownRadiosAndDeepSleep()` — and EXT1 wake config lives in ordinary RAM,
wiped by every deep-sleep reset. The FIRST short press after any boot therefore slept the
device with **no wake source armed**: the button was dead until a power cycle. No test
could catch it — the path is compiled out under Wokwi, and A1–A4 were flagged as
hardware-witness-only. Hardening: `configureExt1Wakeup()` now runs at the top of
`enterDeepSleep()` itself (and the separate call in `shutdownRadiosAndDeepSleep()` is
gone), so no future sleep path can forget the arm.

**F2 — A2/A3 are reverted by requester decision; A1 stays.** The short press once again
captures its photo AND falls through to the normal connectivity mode — BLE advertising
(raised unconditionally on every wake, which also removes the F1 path outright),
`PhotoWake` idle timeout, sleep later via the ordinary armed path. `shortPressWake` and the
"Short-press wake: BLE advertising skipped / returning to deep sleep" logs are gone. The
requester's rule: the device must always come up connectable — whatever woke it, Bluetooth
is how the app reaches it. `BUTTON_LONG_PRESS_MS` **stays at 3000 ms** (clarified
explicitly). A4/A5/A6 and everything in Amendments 2–3 are untouched.

**F3 — a joined SoftAP station now blocks the AP idle teardown.** Reverses the deliberate
"associated but silent must not keep the device awake" rule: `processSoftApLifetime()`'s
Expired arm defers the deadline (`noteApActivity()`) while `softApStationCount() > 0`,
polling the driver only at expiry. Rationale: the app's `/status` poll stops the moment it
backgrounds, and the old rule then tore the AP down at 160 s and slept the device 120 s
later — a connected client losing its device to a timer, exactly what feature.md §2
forbids. An AP with zero stations still expires exactly as before, so the recovery path
(`SoftAP down: BLE advertising restored`) and its serial witnesses are unchanged.

**F4 — the long-press window now ends on ANY write, PING included.** The
`LongPressWindow → PhotoWake` promotion moves from `handleBleCommand` (which PING never
reaches — it short-circuits inside `onWrite`) into `noteBleActivity()`, which fires for
every write. Closes the A6 gap where a heartbeat-only session kept the window's stale
`s_modeStartMs` and slept INSTANTLY, notice-free, the moment its central dropped; such a
session now gets the normal `IDLE_TIMEOUT_MS` reconnect grace and `GOING_TO_SLEEP` notice.
The window itself still bounds the only case it was ever for: a long press that nobody
connects to.

**Battery consequence, restated.** With F3, a phone that joins the AP and is then pocketed
keeps the device awake indefinitely — the same overruled trade-off recorded under A6, now
extended to Wi-Fi clients. Carried in `feature.md` §5.

**Tests.** `test_idle_timeout_emits_going_to_sleep.py` pinned the pre-A6 contract and is
replaced by `02_nominal_capture/test_connected_central_never_idled_out.py` (connect →
one PING → 150 s of silence stays up → `SLEEP` still sleeps promptly). The §6 entry
`test_short_press_is_photo_only.py` is withdrawn (F2 reverts the behavior it describes);
`test_softap_idle_restores_ble.py` is unaffected (the bleak host never joins the AP, so
the zero-station expiry it exercises still fires).

## 5. Commit Plan

1. `feat(http): add POST /sleep route` — `SleepHandler` seam in `HttpServer.h`,
   `handleSleep` + registration in `HttpServer.cpp`.
2. `feat(sys): wire http sleep to deferred shutdown` — `handleHttpSleepRequest` in
   `main.cpp`, injected beside the existing setters; MSC-active guard.
3. `fix(contracts): allow bunyan fields on LogStreamEvent` — declare `name`/`hostname`/`pid`
   so the schema matches what `Logger.cpp` actually emits, and drop them from `required`
   so the Logger's short internal variant validates too.
4. `test(http): cover sleep route outcome mapping` — Unity tests for the three cases.

After all commits run `./test.sh all` and record the result in `negotiation.log`.

## 6. E2E Test Plan

### 02_nominal_capture/test_http_sleep_request.py
- **User Story**: A user connected over Wi-Fi puts the device to sleep without returning
  to Bluetooth first.
- **Steps**: bring the device up on Wi-Fi (existing `START_AP` helper — `SWITCH:wifi` no
  longer raises anything) → `POST http://<ip>/sleep` → read the response before the link
  drops.
- **Assertions**: response is 200 with `{"status":"sleeping"}`; serial log contains
  "Sleep requested" then "Entering deep sleep"; the HTTP surface is unreachable afterwards.

### 03_robustness_and_limits/test_http_sleep_responds_before_teardown.py
- **User Story**: The acknowledgement always reaches the app, never lost to the teardown.
- **Steps**: `POST /sleep` and assert on the *response* rather than on serial ordering.
- **Assertions**: the client receives a complete 200 body; the serial log shows the
  deep-sleep entry strictly after the response was written.

### 03_robustness_and_limits/test_http_sleep_refused_during_msc.py
- **User Story**: A mounted USB volume is not yanked out from under the host.
- **Steps**: `USB_MSC=1` build with the volume mounted → `POST /sleep`.
- **Assertions**: 500; device stays awake; no "Entering deep sleep" in the serial log.
- **Note**: device-gated like the other USB-MSC e2e — skipped where the hardware is absent.

### ~~02_nominal_capture/test_short_press_is_photo_only.py~~  *(withdrawn by Amendment 4)*
- F2 reverts the behavior this plan described: a short press captures AND raises
  Bluetooth. `test_short_press_still_captures.py` (Wokwi) remains the capture witness;
  the connectable-after-press behavior is covered by the bench witness in Amendment 4's
  verification and by `test_ble_discover_and_connect.py` after any wake.

### 02_nominal_capture/test_long_press_three_seconds.py  *(amendment, real hardware)*
- **User Story**: Holding the button brings Bluetooth back, and only Bluetooth.
- **Steps**: from deep sleep, hold ~2.5 s (expect a capture), then hold ~3.5 s.
- **Assertions**: the 2.5 s hold takes a photo and stays up advertising (Amendment 4:
  every wake raises Bluetooth); the 3.5 s hold logs the advertising window, takes **no**
  photo, and shows no Wi-Fi work of any kind.

### 02_nominal_capture/test_connected_central_never_idled_out.py  *(amendment 4)*
- **User Story**: A connected but quiet phone is never disconnected by a timer.
- **Steps**: connect + subscribe → one PING → total silence for 150 s (past the 120 s
  window) → then write `SLEEP`.
- **Assertions**: no `GOING_TO_SLEEP` and the link still up through the silence; the
  explicit `SLEEP` then produces the notice and the link drop within seconds — the app is
  still the way out. Replaces `test_idle_timeout_emits_going_to_sleep.py`, which pinned
  the pre-A6 contract.

### 01_system_ready/test_cold_boot_is_bluetooth_only.py  *(amendment 2)*
- **User Story**: The camera always comes up on Bluetooth and never reaches for Wi-Fi.
- **Steps**: provision a network with `CONNECT:` and let it join, then power-cycle.
- **Assertions**: the boot log contains `BLE advertising started` and **none** of "boot
  rejoin", "Connecting to STA", "SCAN_WIFI starting", `WIFI_READY`. Then write `SCAN_WIFI`
  over BLE and assert the scan DOES run and `NETWORKS:` arrives — on-request still works.
- **Note**: replaces the planned `test_no_scan_without_request.py`, which assumed a
  cold-boot rejoin still happened.

### 02_nominal_capture/test_switch_wifi_no_creds_fails.py  *(amendment 2, rewritten)*
- **User Story**: Asking to "rejoin" is refused cleanly rather than half-attempted.
- **Steps**: from a Bluetooth link, write `SWITCH:wifi`.
- **Assertions**: exactly one `SWITCH_FAILED:wifi`, **no** `SWITCHING:wifi` before it, and
  a follow-up STATUS re-reports a non-wifi transport over the still-live BLE link.
- **Note**: rewritten in place — the old state-conditional branches are gone because
  there is no credential state for the bench to be in any more.

### 02_nominal_capture/test_sta_join_capture.py  *(amendment 3)*
- **User Story**: A user joins their household network fresh and takes a photo over it.
- **Steps**: BLE pair → `CONNECT:<NETWORK_ID>:<NETWORK_PASS>` (credentials from the
  repo-root `.env`; skips when unset) → observe the exclusivity teardown of BLE →
  `GET /status`, `POST /capture`, `GET /photos/<id>` over the LAN. Sibling tests drive
  `POST /bluetooth` (wifi-join → Bluetooth; was `POST /transport {"transport":"ble"}` before Amendment 6) and `POST /sleep`
  (wifi-join → no connection) from the same established STA link.
- **Assertions**: `current_transport` is `wifi_sta`; the capture returns an id and the
  JPEG bytes stream back; LINK_READY completes the switch back; the surface goes dark
  after the accepted sleep. Host must sit on the same LAN.

### 03_robustness_and_limits/test_switch_ble_reverts_to_origin.py  *(amendment 3)*
- **User Story**: A mode change that nobody completes puts the link back where it was.
- **Steps**: join the household network → `POST /bluetooth` →
  connect NO central → wait out the bounded LINK_READY window.
- **Assertions**: the device answers `GET /status` on its previous STA lease again with
  `current_transport` `wifi_sta` and the origin SSID — the revert happened in the link
  itself, from the RAM session snapshot, not just in reporting. The SoftAP-origin revert
  is not host-drivable (the host cannot take the AP's single client slot) and stays with
  the Android wifi-ap fallback phase.

### 03_robustness_and_limits/test_connected_device_is_never_idled_out.py  *(amendment, real hardware)*
- **User Story**: A connected phone is not disconnected by a timer.
- **Steps**: long-press → connect a central → send nothing but heartbeats past both the
  120 s advertising window and `IDLE_TIMEOUT_MS`.
- **Assertions**: no "Idle timeout reached" and no "BLE advertising window elapsed"; the
  link is still up. Then write `SLEEP` and assert it sleeps promptly — the app is still the
  way out.

Run `./test.sh e2e` to validate.

## 7. Examples

| Example | Path | Why it is the reference |
| --- | --- | --- |
| Injected-backend HTTP route | `esp32-s3/lib/HttpServer/HttpServer.cpp:368-395` (`handlePostCapture`) | The exact shape `handleSleep` copies: `noteActivity()`, null-backend → 503/500, outcome → status code, no policy in the route. |
| Backend seam declaration | `esp32-s3/lib/HttpServer/HttpServer.h:53-65` | How `SleepOutcome` / `SleepHandler` / `setSleepHandler` should be declared and documented, incl. the `pio test` link-time rationale. |
| Deferred shutdown from a callback | `esp32-s3/src/main.cpp:50-62`, `:1051-1058`, `:2018-2029` | The BLE `SLEEP` opcode doing precisely what the HTTP route must do — set the flag, let `loop()` act. |
| The sleep sequence itself | `esp32-s3/src/main.cpp:1983-1988` (`enterDeepSleepWithNotice`) | Reused unchanged by both entry points. |
| Handler injection site | `esp32-s3/src/main.cpp:1671-1677` | Where `setSleepHandler(handleHttpSleepRequest)` goes. |
| Prior sleep contract | `features/2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status/` | Defines `SLEEP` / `GOING_TO_SLEEP` and explicitly defers the user-facing control to this feature. |
| Unity HTTP tests | `esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp:243-296` | The assertion style for opcode/outcome mapping tests. |

### Amendment 5 — SoftAP stability: station inactivity, split station events, PS_NONE after BLE teardown, bounded HTTP capture wait

Companion to ui_spec B15 (the failing `./tests.sh e2e android wifi-ap` journey). Device-side
contributors, none of which changes a contract surface:

- **Ghost stations blocked the single client slot.** With `SOFTAP_MAX_CLIENTS = 1` and no
  AP inactivity timer, a client that vanished without deauthing sat in the driver's table
  for the IDF default 300 s — its slot refused the real re-join (surfacing app-side as
  `unavailable`, indistinguishable from "AP absent") while Amendment 4 F3's "station is
  presence" deferral kept the dead AP up indefinitely. `startSoftAP()` now calls
  `esp_wifi_set_inactive_time(WIFI_IF_AP, cfg::SOFTAP_STA_INACTIVE_TIMEOUT_S)` (new
  constant, 60 s). F3 stays — the inactivity timer is what makes it safe against ghosts.
- **Station connect and disconnect were one indistinguishable flag**, so a departing
  client refreshed the idle deadline exactly like an arriving one and a flapping
  association left no trace. Split into separate pending flags capturing the `aid` (this
  IDF's disconnect event has no reason code); `tickSoftAp()` now logs
  `SoftAP station connected aid=N` / `SoftAP station left aid=N` and calls
  `noteApActivity()` only on CONNECT. The E2E-asserted `SoftAP stations=N` line is
  unchanged and still emitted on both edges.
- **The AP ran under modem sleep for its whole life.** `preferWifiCoex()` sets
  `WIFI_PS_MIN_MODEM` at bring-up (mandatory while BT is enabled — IDF aborts otherwise)
  and nothing ever lifted it after the exclusivity teardown removed the mandate. New
  `wifiManager::disablePowerSave()` (PS_NONE + log line) runs in `finalizeWifiBringUp()`
  immediately after `bleConnectivity::teardown()`; `bleConnectivity::init()` defensively
  re-enters MIN_MODEM before NimBLE init if any Wi-Fi mode is up, so no future path can
  re-raise BLE into the abort.
- **`POST /capture` blocked loopTask for up to 20 s** (`CAPTURE_WAIT_TIMEOUT_MS`) inside
  `WebServer::handleClient()`, starving every other TCP request — including the app's 4 s
  status poll, whose 2 misses then declared the AP lost — against an app capture budget of
  8 s. `requestCapture()` takes a `maxWaitMs` (default unchanged for the wake/Wokwi
  paths); the HTTP handler passes new `cfg::HTTP_CAPTURE_WAIT_TIMEOUT_MS = 6 000`: a
  truthful 500 inside the app's window, the capture finishing on Core 1, and a blind
  retry answered by the honest 409 in-flight gate. `/capture` stays synchronous — no
  contract change.
- **Heap witness**: while the AP is the active transport, `loop()` logs
  `heap free=… min=…` every 30 s (heap exhaustion presents as refused associations and
  dropped sockets, invisible without this in the serial capture the suite already greps).

**Tests**: new `03_robustness_and_limits/test_softap_station_drop_rejoin.py` (bleak,
opt-in via `SOFTAP_HOST_IFACE=<dedicated wifi iface>` + nmcli — the only test allowed to
join the AP from the host): BLE → START_AP → host joins → `/health` → clean disconnect →
re-join → `/health`; the second join is the freed-slot witness. The Android suite gains
the `WIFI_AP_STABILITY=1` drop→re-join phase (tests.sh + `wifi-ap-reconnect.yaml`)
asserting `SoftAP station left aid=` plus two `stations=1` epochs and the ABSENCE of the
low-energy fallback line.

### Amendment 6 — `POST /transport` → bodiless `POST /bluetooth`; the server answers CORS preflights

**Bench finding (2026-08-22).** From the Expo **web** app, switching back from Wi-Fi to
Bluetooth never reached the device. Chrome's devtools showed `OPTIONS /transport → 404`:
`postTransport` sent a JSON body with `Content-Type: application/json`, which is not a
CORS-simple request, so the browser preflighted it; `HttpServer.cpp` registered
`/transport` for `HTTP_POST` only and the Arduino `WebServer` matches methods strictly, so
the `OPTIONS` fell through to `handleNotFound` → 404. `enableCORS(true)` only decorates
responses with `Access-Control-Allow-*` — it answers no preflight. A non-2xx preflight
makes `fetch` reject with a `TypeError` before any POST goes out; native Android never
preflights, which is why only the web app was affected, and why no web E2E (in-page
`window.fetch` stub), Prism (auto-answers `OPTIONS` 204), or bleak test (urllib) ever saw it.

**Contract.** `/transport` is gone. Its only reachable arm was `{"transport":"ble"}` (the
`wifi` arm was an unconditional 503 since Amendment 3), so it is replaced by
**`POST /bluetooth`** — the Bluetooth counterpart of the per-resource `/wifi/*` routes,
**with no request body**. A bodiless POST has no `Content-Type`, is CORS-simple, and is
never preflighted: the bug cannot recur on this route by construction. `TransportSwitchRequest`
is dropped; `TransportSwitchResult.transport` narrows to `ble`. Responses are unchanged:
200 `{transport:"ble", state:"switching"|"active"}`, 409 `SWITCH_IN_PROGRESS |
CAPTURE_IN_PROGRESS | UPLOAD_IN_PROGRESS`, 503 `SWITCH_FAILED`. The contract now also states
that every path answers `OPTIONS` with 204 + `Access-Control-Allow-*: *`.

**Firmware.** `lib/HttpServer/HttpServer.cpp`: `handlePostTransport` → `handlePostBluetooth`
(no body parse; calls the injected `s_transportSwitchHandler("ble")`, same outcome → status
mapping); route `pServer->on("/bluetooth", HTTP_POST, …)`. `handleNotFound` answers
`HTTP_OPTIONS` with `Access-Control-Max-Age: 600` + `send(204)` for any path before the 404
(the three `Access-Control-Allow-*` headers ride along via `enableCORS`) — hardening so a
future JSON body on `/capture` or `/sleep` cannot reintroduce the failure. The backend
(`CommandSurface.cpp::handleTransportSwitchRequest`) keeps its `kind` parameter — the BLE
`SWITCH:<kind>` arm still uses it — and its `wifi` branch is now reachable from BLE only.
`Transport.cpp` arms the teardown with reason `POST /bluetooth`, so the serial witness is
`SoftAP teardown armed (POST /bluetooth)`.

**E2E.** `test_sta_join_capture.py` and `test_switch_ble_reverts_to_origin.py` send the bodiless
`POST /bluetooth`. New `test_sta_bluetooth_preflight_answered`: a browser-shaped
`OPTIONS /bluetooth` (`Origin`, `Access-Control-Request-Method: POST`,
`Access-Control-Request-Headers: content-type`) must answer 2xx with
`Access-Control-Allow-Origin: *` and `Access-Control-Allow-Headers`, must not touch the
transport state (`/status` still `wifi_sta`), then the real POST re-advertises. Android:
`tests.sh` gains a default closing `_return_to_ble_phase` (`WIFI_AP_RETURN=0` skips) that runs
`wifi-ap-to-ble.yaml` and requires `SoftAP teardown armed (POST /bluetooth)` +
`SoftAP down: BLE advertising restored (low energy fallback)` in the serial log; the
`WIFI_AP_FALLBACK=1` phase now ends on the `wifi-ap-ble-restored.yaml` assertion instead of
"verify interactively". *(Not run this round — no ESP32 serial port was attached.)*

### Amendment 7 — Wi-Fi → BLE switch: coexistence until the new link is confirmed (no revert ladder)

**Bench (2026-08-22, web app, STA origin).** `POST /bluetooth` → the firmware tore Wi-Fi down
FIRST, re-advertised BLE, no central subscribed within 30 s → `SWITCH_FAILED:ble` → the
Amendment 3 revert ladder rejoined the STA from the RAM snapshot **beside the advertising
NimBLE** → `wifi_hw_start → coex_update_lpclk_interval → coex_core_disable → abort()` →
reboot. Root cause of the abort: `disablePowerSave()` (Amendment 5) had put the Wi-Fi driver at
`WIFI_PS_NONE` (legal, BT down); `esp_wifi_set_ps()` writes a static the Arduino `WIFI_OFF`
path's `esp_wifi_deinit()` does not reset, so the rejoin started Wi-Fi at PS_NONE with the BT
controller up — IDF's "modem sleep must be enabled when both are on" rule. The Arduino sticky
`_sleepEnabled` is only re-applied on `STA_START`, after the hardware start that aborts, and
`WiFi.setSleep()` never reaches the driver in AP-only mode, so the previous belt-and-braces in
`bleConnectivity::init()` could not have caught it either.

**Design change (requester).** The window in which the phone had NO transport at all was the
fragility. Per the contract text that already existed ("the device does NOT tear Wi-Fi down until
the new BLE link is confirmed") and the exclusivity spec's sanctioned overlap ("while a switch
establishes the new link"), `PendingSwitch::BleWaiting` is now a **coexistence window**:

- Entry (`processPendingSwitch`, loop): `wifiManager::enableModemSleepForBle()` (the renamed
  `restoreModemSleepBeforeTeardown`: `esp_wifi_set_ps(MIN_MODEM)` in the DRIVER, public, also run
  by every Wi-Fi teardown) → `bleConnectivity::init()` → `startAdvertising()`. **Wi-Fi is kept**:
  HTTP keeps serving, `/status` / STATUS keep reporting the Wi-Fi kind, a re-POST is 409.
  Serial: `switch ble START — BLE advertising beside <kind>, Wi-Fi kept up`.
- Success on `isLinkReadyEmitted()` (the app's CCCD subscribe): `setActiveTransport(BleActive)`
  emits `TRANSPORT:ble` over the NEW link first, then `httpServer::stop()`, `mdnsManager::stop()`,
  `wifiManager::disconnect()` (AP or STA), `bleConnectivity::onWifiDown()`. Serial:
  `transport <kind> -> ble`, `switch ble SUCCESS — Wi-Fi torn down after LINK_READY`. The LED
  handover uses `rgbLed::onWifiIdle(isCentralConnected)`, NOT `onBleConnected()`:
  the latter no-ops while `wifiOwnsLed()` (the RGB state is still `WifiConnected`
  green at that instant), so it would leave the LED stuck green; `onWifiIdle` is
  the ungated "Wi-Fi released the LED" transition → solid blue for the
  subscribed central (advertising blink if it dropped in the same tick).
- Timeout (`BLE_SWITCH_WAIT_LINK_READY_MS`, 30 s): `notifySwitchFailed("ble")` +
  `notifyTransport(<old>)` (contract: `TRANSPORT:<old>` follows `SWITCH_FAILED`; reaches a
  connected-but-unsubscribed central only), `bleConnectivity::teardown()`, then the new
  `wifiManager::restoreLinkPowerAfterBle()` (= `disablePowerSave()` + STA
  `reassertLinkPowerState()`). Serial: `switch ble timeout — BLE dropped, <kind> kept`. Nothing
  to revert: the link was never left.
- **Deleted**: `PendingSwitch::BleReverting`, `RevertStage`, `s_switchOriginMode`, the RAM
  session snapshot (`s_sessionWifiSsid/Password/Mode`), both BleReverting arms, and the
  AP-without-central shortcut (`requestSoftApStopToBle` / `s_pendingApStop` / `s_apStopToBle`,
  step 3 of `processSoftApLifetime`) — one path for every origin.
- Hazards closed: `processBleCentralDisconnect()` returns early during BleWaiting (a central that
  connects and drops before subscribing neither cancels the switch nor costs the STA; NimBLE's
  `onDisconnect` already resumes advertising); `processSoftApLifetime` calls
  `wifiManager::noteApActivity()` while a switch is pending so the AP idle deadline cannot
  expire underneath the window; the BLE `STATUS` handler answers `ble` when
  `transport::bleSwitchLinkReady()` (subscribe seen, loop tick not yet run) so the app never
  sees the departing Wi-Fi kind on the new link. `finalizeWifiBringUp` is untouched —
  Wi-Fi bring-up still tears BLE down (`test_startap_tears_ble.py` stands).

**E2E.** `test_switch_ble_reverts_to_origin.py` → `test_switch_ble_timeout_keeps_wifi.py`
(STA answers `/status` throughout the window with no two consecutive misses, device discoverable
over BLE during the window and NOT after it, same SSID/lease after — also the regression guard for
the coex abort). `test_sta_to_ble_switch`: `/status` still answers right after the 200; after
`LINK_READY` the central must receive `TRANSPORT:ble`, THEN HTTP dies within 10 s with the BLE
link intact. `tests.sh` `_return_to_ble_phase` witnesses: `switch ble START — BLE advertising
beside wifi_ap`, `transport wifi_ap -> ble`, `switch ble SUCCESS — Wi-Fi torn down after
LINK_READY`. Not run this round (no ESP32 attached). `./test.sh all` green.
