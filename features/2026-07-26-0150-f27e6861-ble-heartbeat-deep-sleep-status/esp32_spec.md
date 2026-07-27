---
spec: esp32
id: 2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status
title: BLE keep-alive heartbeat with deep-sleep status notification
status: agreed
objection_count: 0
created: 2026-07-26
---

# ESP32 Review

## 0. Revision — post-implementation simplification (2026-07-26)

**Defect fixed: PING did not reset the inactivity timer.** `lastActivityMs` is
only written by `handleBleCommand`, but `CommandCallbackHandler::onWrite`
answers a PING with PONG and `return`s before reaching `commandCallback` — so
the keep-alive never deferred the idle timeout and the device deep-slept
`cfg::IDLE_TIMEOUT_MS` after the last *app-level* command no matter how
faithfully the app heartbeat ran. That breaks the AC "the device resets its
inactivity timer on any `PING`" and made the whole heartbeat inert. Fix: a new
`bleConnectivity::ActivityCallback` (`setActivityCallback`), invoked from the
PING branch of `onWrite` and registered in `setup()` as `noteBleActivity`
(`lastActivityMs = millis()`). PING still never reaches `handleBleCommand`, so
it still cannot promote `LongPressWindow → PhotoWake` — that separation was the
original reason for the short-circuit and is preserved. The
`03_robustness_and_limits/test_ping_resets_inactivity.py` bleak witness covers
this on real hardware.

The rest of the revision is structural, with no on-air behavior change; the
`main.cpp` structure in §4.5 was refactored:

- The teardown body shared by the `TRANSFER_COMPLETE` block, the notice path,
  and the long-press window-elapsed path is factored into a single
  `shutdownRadiosAndDeepSleep()`; `enterDeepSleepWithNotice()` is now just
  notify + flush + that shared teardown.
- The two deferred flags (`shutdownRequested`, `s_sleepNoticeRequested`)
  are replaced by one `enum class ShutdownRequest { None, TransferComplete,
  SleepWithNotice }` volatile, switched on in `loop()`.
- The structurally redundant `s_goingToSleepEmitted` guard was dropped
  (`enterDeepSleepWithNotice()` is called only from `loop()` and never
  returns).
- The long-press window-elapsed path now reuses the shared teardown (it
  previously skipped the radio stop calls before `enterDeepSleep()`); it
  still emits no `GOING_TO_SLEEP` (contract: notice is only for
  inactivity-timeout + `SLEEP`).

## 1. Verdict

**Feasible — no objections.** The feature extends the existing `PING`/`PONG`
link-level heartbeat (`esp32-s3/lib/BleConnectivity/BleConnectivity.cpp:27-34`,
`Config.h:108-109`), the existing `lastActivityMs` idle-timeout check in
`loop()` (`esp32-s3/src/main.cpp:445-449`), and the existing `TRANSFER_COMPLETE`
teardown path (`main.cpp:432-443`) with: (a) one new Command opcode `SLEEP`
parsed exactly like `TRANSFER_COMPLETE` (`BleCommandParser.cpp:28-29`), (b) one
new Status token `GOING_TO_SLEEP` notified through the existing
`notifyStatus()` helper (`BleConnectivity.cpp:280-286`), and (c) a unified
pre-sleep shutdown sequence that emits the notice, takes a bounded flush
window, mirrors the `TRANSFER_COMPLETE` teardown, then calls the existing
`enterDeepSleep()` (`main.cpp:251-258`).

The contract surface is unchanged against `/contracts/ble/gatt-profile.yaml`:
no new characteristics, UUIDs, services, properties, or `format` values — only
the two free-form UTF-8 vocabularies on the existing Command (`...5679`,
write) and Status (`...567a`, notify) characteristics grow by one opcode and
one token. The contract file already lists `SLEEP` in the Command comment
(`gatt-profile.yaml:30-39`) and `GOING_TO_SLEEP` in the Status comment
(`gatt-profile.yaml:46-55`); this spec implements exactly those.

Key feasibility findings (detailed in §3 / §4):

- **Reuse, not rebuild.** The idle-timeout path today calls only
  `configureExt1Wakeup() + enterDeepSleep()` and leaves the BLE radio to be
  hard-cut by `esp_deep_sleep_start()`. This feature prepends a
  `notifyStatus(GOING_TO_SLEEP)` + bounded flush + the same Wi-Fi/BLE teardown
  the `TRANSFER_COMPLETE` path already uses (`httpServer::stop` →
  `mdnsManager::stop` → `wifiManager::disconnect` → `bleConnectivity::stopAdvertising`
  → `NimBLEDevice::deinit(true)`). The teardown order is validated against
  `main.cpp:432-441`.
- **No cross-task race.** Both the idle-timeout branch and the new `SLEEP`
  command funnel into `loop()` (the `SLEEP` write callback only sets a deferred
  `volatile bool s_sleepNoticeRequested = true`, mirroring the existing
  `shutdownRequested` pattern at `main.cpp:43,114,432`). The shutdown sequence
  therefore runs single-threaded from `loop()`; `esp_deep_sleep_start()` never
  returns, so the "exactly once" guarantee is structural, not mutex-based. No
  ISR, no critical section required.
- **Inactivity window value change.** `cfg::IDLE_TIMEOUT_MS` today is
  `300000` (5 min, `Config.h:46`). feature.md §2 pins the device-side
  inactivity window at 120 s; this spec changes `IDLE_TIMEOUT_MS` to `120000`.
  The long-press advertising-window cap (`BLE_ADVERTISING_WINDOW_MS`,
  `Config.h:59`) stays a *separate* constant (also 120000 but anchored at the
  long-press threshold crossing, not at last activity) — promotion from
  `LongPressWindow → PhotoWake` (`main.cpp:61-67`) remains meaningful because it
  switches the *trigger* (window-cap-from-threshold → idle-from-last-activity),
  so app activity during the window still extends the session. See §3 / §4.
- **No new GPIO, no new RTC variables, no new tasks.** The EXT1 wake source on
  GPIO 0 (`Config.h:21-23`, `DeepSleep.h:16`, `main.cpp:192-201`) is reused
  unchanged; `configureExt1Wakeup()` is called by the unified shutdown path
  exactly as today. New RAM is two `static` flags (~2 B) plus the new `cfg::`
  string constants in flash (~14 B). Far under the 512 KB per-feature budget.
- **No- subscriber behavior is benign.** If no central is subscribed to the
  Status CCCD, `NimBLECharacteristic::notify()` silently drops the packet; the
  device still flushes and sleeps. The app simply sees an abrupt disconnect
  (falls back to `DISCONNECTED`, per feature.md §2). This is documented, not a
  defect.
- **`TRANSFER_COMPLETE` is unchanged.** It keeps its fast teardown (no
  `GOING_TO_SLEEP`); the app receives an abrupt disconnect as today. This is
  the explicit contract (`gatt-profile.yaml:50-55` lists only inactivity-timeout
  and `SLEEP` as `GOING_TO_SLEEP` triggers). The `SLEEP` path does NOT collapse
  into `TRANSFER_COMPLETE` — they share teardown *body* but differ on the
  notice prefix.

## 2. Active Objections

_None._ The plan was reviewed against the real firmware (`main.cpp`,
`BleConnectivity.{h,cpp}`, `BleCommandParser.{h,cpp}`, `Config.h`) and
`/contracts/ble/gatt-profile.yaml`. No contract violation, no hardware
constraint violation, no memory/power/security regression was found.

Cross-review of `ui_spec.md` (negotiation round): no cross-side
incompatibility found. Verified — (a) GOING_TO_SLEEP "authoritative
end-of-session" wording aligns with §4.7 no-subscriber-still-sleeps fallback
(the UI spec's `03_robustness_and_limits/unplanned_disconnect` test mirrors
the `DISCONNECTED` fallback); (b) cadence 30 s PING vs 120 s inactivity
tolerates ≥3 missed ticks; (c) the UI's `ble.disconnect` after `GOING_TO_SLEEP`
races the device's `NimBLEDevice::deinit(true)` but is benign —
`cancelDeviceConnection` is safe on an already-dropped link (no contract
defect); (d) `SLEEPING` terminal on the app side matches the device's
cold-wake-only re-advertise; (e) `GOING_TO_SLEEP` is a bare UTF-8 token (no
`:` arg) on both sides (`gatt-profile.yaml:46-55`, `BLE_PAYLOAD_GOING_TO_SLEEP`
constant, `BLE_PAYLOAD_TOKENS.GOING_TO_SLEEP`).

Genuine design decisions recorded for traceability in §3 / §4 (not objections):

- Idle-timeout path now emits `GOING_TO_SLEEP` + flush + full teardown (today
  it hard-cuts via `esp_deep_sleep_start()`).
- `SLEEP` is parsed in `bleCommandParser` (mirrors `TRANSFER_COMPLETE`), not
  short-circuited in `BleConnectivity::onWrite` like `PING`. Rationale: `SLEEP`
  must reset the inactivity timer, which is owned by `handleBleCommand`
  (`main.cpp:68`) via `lastActivityMs = millis()` at the top of that callback
  — short-circuiting in `onWrite` would bypass that reset.
- Flush window = 200 ms, blocking `delay()`, in the shutdown path only.
- Long-press window-elapsed path (`main.cpp:456-465`) does **not** emit
  `GOING_TO_SLEEP` (contract lists only inactivity-timeout + `SLEEP`).

## 3. Hardware Constraints

- **Pin assignment / wake source.** No new GPIO. The deep-sleep wake source
  stays EXT1 `ANY_LOW` on GPIO 0 (BOOT), selected by the existing
  `configureExt1Wakeup()` (`main.cpp:192-201`) and the `BUTTON_PIN_BITMASK` in
  `DeepSleep.h:16`. GPIO 0 is RTC-capable and explicitly off the camera bus —
  `Config.h:19-20` documents that the earlier GPIO 4 choice collided with the
  camera's SCCB SDA line (see `Esp32-CamWebsocket` example, §7), which is why
  the button lives on GPIO 0. The unified shutdown path calls
  `configureExt1Wakeup()` immediately before `enterDeepSleep()` exactly as the
  `TRANSFER_COMPLETE` path does today (`main.cpp:440-441`), so the wake source
  is re-armed on every sleep transition regardless of trigger. feature.md §2
  defers wake-source selection to this spec; the decision is **no change**.
- **Memory.** New state:
  - `static volatile bool s_sleepNoticeRequested` (1 B) — deferred-sleep flag
    set by the `SLEEP` write callback, consumed in `loop()` (mirrors
    `shutdownRequested` at `main.cpp:43`).
  - `static bool s_goingToSleepEmitted` (1 B) — defensive exactly-once guard
    inside the unified shutdown function (see §4; structurally redundant
    because `esp_deep_sleepStart()` never returns, but cheap and documents
    intent).
  - New `cfg::` string constants (`BLE_PAYLOAD_SLEEP[]`, `BLE_PAYLOAD_GOING_TO_SLEEP[]`,
    `SLEEP_NOTIFY_FLUSH_MS`) live in flash via `constexpr` (~14 B).
  - One existing constant value change: `cfg::IDLE_TIMEOUT_MS` 300000 → 120000
    (no size change).
  - Total new RAM ~2 B, new flash ~14 B. Negligible vs the 512 KB per-feature
    budget. No heap allocations, no new FreeRTOS tasks (the `log_ble_stream`
    task is torn down by `NimBLEDevice::deinit(true)` along with the rest of
    the BLE stack, exactly as in the existing `TRANSFER_COMPLETE` path).
- **Power.** No change to the power envelope. Deep sleep stays the existing
  `esp_deep_sleep_start()` path (`main.cpp:251-258`). The only new active-mode
  time is the 200 ms flush window between `notifyStatus(GOING_TO_SLEEP)` and
  `NimBLEDevice::deinit(true)` — ~200 ms at the existing connectivity-mode
  current, far below any >100 mA continuous-draw concern. No new always-on
  peripheral.
- **Security.** `GOING_TO_SLEEP` carries no secret; it is a 14-byte ASCII token.
  The Baby Control service is unsecured by design
  (`gatt-profile.yaml:18-26` security note: no bonding/encryption, "log lines
  must not carry secrets"); adding a non-secret status token on the same
  unsecured `Status` characteristic does not change the threat model. No new
  credentials, no new pairing/bonding flow.
- **Watchdog.** `deinitWatchdogIfActive()` (`main.cpp:204-209`) runs once in
  `setup()` (`main.cpp:355`); the long-lived `loop()` therefore runs
  watchdog-free, as does the unified shutdown path. No new watchdog concern.
  `Serial.flush()` is called inside `enterDeepSleep()` (`main.cpp:256`) before
  `esp_deep_sleep_start()`, so the pre-sleep log lines reach the host.
- **Wokwi divergence.** Under `CAMERA_SENSOR == WOKWI_SIMULATION`, `loop()` is
  compiled out (`main.cpp:428,466` — the entire body is inside `#if
  !(WOKWI_SIMULATION)`), and `setup()` instead spins the diverged
  `while (true) { simulateDeepSleep(); capturePhoto(); }` loop
  (`main.cpp:313-324`). None of the new idle-timeout / `SLEEP` / `GOING_TO_SLEEP`
  paths are reachable under Wokwi. All E2E coverage for this feature is
  therefore real-hardware `bleak` witnesses (§6), skipped in `./test.sh e2e
  simulate` via the `bleak` marker. This mirrors the long-press feature's
  documented Wokwi gate (see `features/2026-07-20-0005-c206a6b0-.../esp32_spec.md`
  §4 "Wokwi sim branch is left diverged").

## 4. Implementation Plan

> All technical details excluded from `feature.md` live here. The
> `feature.md` §2 wording ("non-blocking flush window", "wake source selected
> in esp32_spec.md", "exactly once") is resolved into concrete ESP-IDF/NimBLE
> API calls and `cfg::` constants below.

### 4.1 Files to create or modify

| File | Action | Purpose |
|------|--------|---------|
| `esp32-s3/include/Config.h` | modify | Add `BLE_PAYLOAD_SLEEP[]`, `BLE_PAYLOAD_GOING_TO_SLEEP[]`, `SLEEP_NOTIFY_FLUSH_MS`; change `IDLE_TIMEOUT_MS` 300000 → 120000 |
| `esp32-s3/lib/BleConnectivity/BleCommandParser.h` | modify | Add `CommandType::SLEEP` to the enum |
| `esp32-s3/lib/BleConnectivity/BleCommandParser.cpp` | modify | Parse `"SLEEP"` exact-match → `CommandType::SLEEP` (mirror `TRANSFER_COMPLETE` at `:28-29`) |
| `esp32-s3/src/main.cpp` | modify | Add `s_sleepNoticeRequested` flag, `case SLEEP:` in `handleBleCommand`, unified `enterDeepSleepWithNotice()`, route idle-timeout + SLEEP through it |
| `esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp` | modify | Add `testParseSleepCommand` + `testParseSleepExactOnly` (case/whitespace rejection) |
| `esp32-s3/tests/e2e/bleak_conftest.py` | modify | Add `PAYLOAD_SLEEP`, `PAYLOAD_GOING_TO_SLEEP` constants |
| `esp32-s3/tests/e2e/02_nominal_capture/test_idle_timeout_emits_going_to_sleep.py` | new | bleak witness — idle timeout emits `GOING_TO_SLEEP` then link drops |
| `esp32-s3/tests/e2e/02_nominal_capture/test_manual_sleep_command.py` | new | bleak witness — `SLEEP` command emits `GOING_TO_SLEEP` then link drops |
| `esp32-s3/tests/e2e/03_robustness_and_limits/test_ping_resets_inactivity.py` | new | bleak witness — periodic PING keeps the device awake |
| `esp32-s3/tests/e2e/03_robustness_and_limits/test_going_to_sleep_only_once.py` | new | bleak witness — exactly one `GOING_TO_SLEEP` notification |
| `esp32-s3/tests/e2e/03_robustness_and_limits/test_no_subscriber_still_sleeps.py` | new | bleak witness — device sleeps with no Status subscriber |
| `esp32-s3/tests/e2e/03_robustness_and_limits/test_sleep_does_not_break_transfer_complete.py` | new | bleak regression guard — `TRANSFER_COMPLETE` still tears down without `GOING_TO_SLEEP` |

**Unchanged:** `/contracts/ble/gatt-profile.yaml` (already lists `SLEEP` and
`GOING_TO_SLEEP`), `BleConnectivity.{h,cpp}` (the `notifyStatus()` helper at
`BleConnectivity.cpp:280-286` is reused as-is), `BleLogStreaming.*`,
`DeepSleep.*`, `ButtonPress.*`, `HttpServer.*`, `MdnsManager.*`,
`WifiManager.*`, `Storage.*`, `CameraHandler.*`, `diagram.json`, anything
under `ui/` or `contracts/`.

### 4.2 GATT / HTTP surface

No new characteristics or endpoints. The existing
- Command: `a1b2c3d4-1234-5678-9abc-def012345679` (write) —
  `/contracts/ble/gatt-profile.yaml:40-43`
- Status: `a1b2c3d4-1234-5678-9abc-def01234567a` (notify) —
  `/contracts/ble/gatt-profile.yaml:63-66`

carry the new `SLEEP` opcode (app→device write) and `GOING_TO_SLEEP` token
(device→app notification). The `SLEEP` write reaches `handleBleCommand` (the
existing `CommandCallback` registered at `main.cpp:284`); the `GOING_TO_SLEEP`
notification is emitted via the existing `bleConnectivity::notifyStatus()`
public helper. No new callback registration, no new descriptor, no new CCCD
handling — NimBLE auto-creates the 0x2902 CCCD for the Status characteristic
and the existing `StatusCharCallbacks::onSubscribe` (`BleConnectivity.cpp:126-137`)
already emits `LINK_READY` on subscription, unchanged.

### 4.3 New `cfg::` constants (`esp32-s3/include/Config.h`)

Place the two payload strings near `BLE_PAYLOAD_PONG` at `:109` and the flush
window near `IDLE_TIMEOUT_MS` at `:46`:

```cpp
// Inactivity window (device-side autonomous sleep). feature.md §2 pins the
// target at 120 s. Was 300000 (5 min) before the heartbeat feature; lowered
// so the device sleeps within ~2 min of the app abandoning the link.
constexpr uint32_t IDLE_TIMEOUT_MS = 120000;

// New heartbeat / sleep-vocabulary tokens. Carried by the existing Command
// (write) and Status (notify) characteristics — no new characteristics.
constexpr char BLE_PAYLOAD_SLEEP[]           = "SLEEP";
constexpr char BLE_PAYLOAD_GOING_TO_SLEEP[]  = "GOING_TO_SLEEP";

// Bounded pre-sleep flush window. NimBLE notify() is async: the controller
// ships the GOING_TO_SLEEP PDU on the next BLE connection event. The
// advertising preferred params (BleConnectivity.cpp:259) set a 30–50 ms
// connection interval, so 200 ms = ~4–7 connection events — ample headroom
// for the notify to reach the air before NimBLEDevice::deinit(true) tears
// the controller down. Blocking delay() is acceptable here: this runs in
// the shutdown path only, the task watchdog is already de-initialized
// (deinitWatchdogIfActive in setup()), and the BLE controller ships the
// queued PDU from a separate host-task/core regardless of the main task
// blocking on delay(). "Non-blocking" in feature.md §2 is interpreted as
// "bounded and does not block the BLE controller's notify path" — both hold.
constexpr uint32_t SLEEP_NOTIFY_FLUSH_MS = 200;
```

### 4.4 `BleCommandParser` — add `CommandType::SLEEP`

`esp32-s3/lib/BleConnectivity/BleCommandParser.h`:

```cpp
enum class CommandType {
    PROV,
    START_SOFTAP,
    HOTSPOT,
    TRANSFER_COMPLETE,
    SLEEP,          // NEW — manual sleep request (emits GOING_TO_SLEEP, deep sleep)
    UNKNOWN
};
```

`esp32-s3/lib/BleConnectivity/BleCommandParser.cpp` — add an exact-match branch
mirroring `TRANSFER_COMPLETE` at `:28-29`:

```cpp
    } else if (input == "TRANSFER_COMPLETE") {
        result.type = CommandType::TRANSFER_COMPLETE;
    } else if (input == "SLEEP") {
        result.type = CommandType::SLEEP;
    }
```

Rationale for parsing here (not short-circuiting in `onWrite` like `PING`):
`PING` is short-circuited in `BleConnectivity.cpp:27-34` because it is a
link-level heartbeat that must NOT interact with the app-command layer. `SLEEP`
is an app-level command that must reset the device inactivity timer, and that
reset lives in `handleBleCommand` (`main.cpp:68`, `lastActivityMs = millis()` at
the top of the callback, before the switch). Routing `SLEEP` through the parser
+ `handleBleCommand` therefore reuses the existing activity-promotion hook
without duplication. This mirrors `TRANSFER_COMPLETE` exactly.

Behavior note: the `default:` / `UNKNOWN` path at `BleCommandParser.cpp:32-34`
is unchanged — any string that is not exactly `"SLEEP"` (mixed case, trailing
whitespace, `"SLEEP\n"`, `"SLEEP:X"`) still falls through to `UNKNOWN` and is
logged WARNING. No regression to the existing "anything else → UNKNOWN"
contract.

### 4.5 `main.cpp` — deferred-sleep flag + unified shutdown function

Add near the existing `shutdownRequested` at `:43`:

```cpp
// Deferred-sleep request set by the SLEEP command's write callback and
// consumed in loop(), mirroring the shutdownRequested pattern for
// TRANSFER_COMPLETE. Funneling both the idle-timeout and the SLEEP paths
// through loop() (rather than running the shutdown from the BLE callback)
// keeps the unified shutdown sequence single-threaded — esp_deep_sleep_start()
// never returns, so the "exactly once" guarantee is structural.
static volatile bool s_sleepNoticeRequested = false;
```

Add the unified shutdown function (above `loop()`, near `enterDeepSleep()` at
`:251`):

```cpp
// Unified pre-sleep shutdown. Emits GOING_TO_SLEEP on the Status
// characteristic, takes a bounded flush window, then mirrors the
// TRANSFER_COMPLETE teardown (main.cpp:432-441): stop HTTP, mDNS, Wi-Fi,
// stop BLE advertising, deinit NimBLE, re-arm EXT1 wake, enter deep sleep.
// Called only from loop() (single-threaded). The defensive
// s_goingToSleepEmitted guard is structurally redundant because
// esp_deep_sleep_start() never returns, but documents the exactly-once
// intent and protects against future re-entry.
static bool s_goingToSleepEmitted = false;

void enterDeepSleepWithNotice() {
    if (!s_goingToSleepEmitted) {
        s_goingToSleepEmitted = true;
        LOG_INFO(TAG_SYS, "Emitting GOING_TO_SLEEP before deep sleep");
        bleConnectivity::notifyStatus(cfg::BLE_PAYLOAD_GOING_TO_SLEEP);
        delay(cfg::SLEEP_NOTIFY_FLUSH_MS);  // bounded; see Config.h comment
    }
    LOG_INFO(TAG_BLE, "Sleep teardown (notice path)");
    httpServer::stop();
    mdnsManager::stop();
    wifiManager::disconnect();
    bleConnectivity::stopAdvertising();
    NimBLEDevice::deinit(true);
    LOG_INFO(TAG_BLE, "Radios shutdown complete");
    configureExt1Wakeup();
    enterDeepSleep();   // logs "Entering deep sleep", Serial.flush(), esp_deep_sleep_start()
}
```

Wire `SLEEP` into the existing `handleBleCommand` switch (`main.cpp:71-120`),
alongside `TRANSFER_COMPLETE`:

```cpp
    case bleCommandParser::CommandType::SLEEP:
        LOG_INFO(TAG_BLE, "SLEEP command, requesting noticed shutdown");
        // lastActivityMs was already reset at the top of this callback,
        // satisfying "SLEEP resets the inactivity timer before the sequence
        // runs" (feature.md §2) and eliminating the timer-vs-teardown race.
        s_sleepNoticeRequested = true;
        break;
```

Modify `loop()` (`main.cpp:427-466`) — insert the notice-path block after the
existing `shutdownRequested` block and before the idle-timeout check; route
both the idle-timeout and the `SLEEP`-requested branches through the unified
function:

```cpp
    if (shutdownRequested) {
        // TRANSFER_COMPLETE — existing path, UNCHANGED: no GOING_TO_SLEEP.
        // (Contract: GOING_TO_SLEEP is only for inactivity-timeout + SLEEP,
        //  per gatt-profile.yaml:50-55.)
        LOG_INFO(TAG_BLE, "Shutting down radios (TRANSFER_COMPLETE)");
        httpServer::stop();
        mdnsManager::stop();
        wifiManager::disconnect();
        bleConnectivity::stopAdvertising();
        NimBLEDevice::deinit(true);
        LOG_INFO(TAG_BLE, "Radios shutdown complete");
        configureExt1Wakeup();
        enterDeepSleep();
        return;
    }

    if (s_sleepNoticeRequested) {
        LOG_INFO(TAG_BLE, "Sleep requested (SLEEP command)");
        enterDeepSleepWithNotice();
        return;   // never reached
    }

    if (millis() - lastActivityMs > cfg::IDLE_TIMEOUT_MS) {
        LOG_INFO(TAG_SYS, "Idle timeout reached, entering deep sleep with notice");
        enterDeepSleepWithNotice();
    }

    // Long-press advertising-window cap. UNCHANGED: does NOT emit
    // GOING_TO_SLEEP (contract lists only inactivity-timeout + SLEEP).
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        if (millis() - s_modeStartMs > cfg::BLE_ADVERTISING_WINDOW_MS) {
            LOG_INFO(TAG_SYS,
                     "BLE advertising window elapsed (%lu ms), "
                     "entering deep sleep",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            configureExt1Wakeup();
            enterDeepSleep();
        }
    }
```

Execution flow for the two new paths:

```
SLEEP command:
  NimBLE onWrite (BLE host task) → handleBleCommand:
    lastActivityMs = millis()  (reset; existing line at main.cpp:68)
    case SLEEP: s_sleepNoticeRequested = true
  loop() (main task, next iteration):
    s_sleepNoticeRequested? → enterDeepSleepWithNotice():
      notifyStatus("GOING_TO_SLEEP")
      delay(200 ms)  [SLEEP_NOTIFY_FLUSH_MS]
      httpServer::stop / mdnsManager::stop / wifiManager::disconnect /
      bleConnectivity::stopAdvertising / NimBLEDevice::deinit(true)
      configureExt1Wakeup() / enterDeepSleep() → esp_deep_sleep_start()

Idle timeout (no SLEEP, no activity for 120 s):
  loop(): millis() - lastActivityMs > IDLE_TIMEOUT_MS
    → enterDeepSleepWithNotice()  (same sequence as above)
```

### 4.6 Data & memory footprint

Per-session, new state in `main.cpp`: `s_sleepNoticeRequested` (1 B, volatile)
+ `s_goingToSleepEmitted` (1 B, static). New `cfg::` flash constants:
`BLE_PAYLOAD_SLEEP` (6 B), `BLE_PAYLOAD_GOING_TO_SLEEP` (15 B),
`SLEEP_NOTIFY_FLUSH_MS` (4 B, `constexpr uint32_t`). Total new RAM ~2 B, new
flash ~25 B. No heap. No new FreeRTOS task. No `RTC_DATA_ATTR` (sleep state is
not retained across deep sleep — cold wake re-runs `setup()`). Far under the
512 KB per-feature budget.

### 4.7 No-subscriber behavior

`bleConnectivity::notifyStatus("GOING_TO_SLEEP")` calls
`pStatusChar->setValue(...)` + `pStatusChar->notify()`
(`BleConnectivity.cpp:280-286`). NimBLE's `notify()` is a no-op delivery when
no central has written the Status CCCD to enable notifications — the PDU is
simply not queued. The device still takes the flush window and sleeps exactly
the same way. The app, on such a transition, sees an abrupt BLE disconnect and
falls back to the existing `DISCONNECTED` handling (feature.md §2 "if the link
drops without a preceding `GOING_TO_SLEEP`"). This is intentional and
documented; it is not a defect.

### 4.8 Tests

#### Unity host tests (`esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`)

Mirror the conventions at `:11-61` and add to the `RUN_TEST` list at `:256+`:

- `testParseSleepCommand` — `parse("SLEEP")` → `CommandType::SLEEP`, empty
  `ssid`/`password`.
- `testParseSleepExactOnly` — `parse("sleep")`, `parse("SLEEP\n")`,
  `parse("SLEEP ")`, `parse("SLEEP:X")` all → `CommandType::UNKNOWN` (mirror
  the PING exactness tests at `:63-77`; the parser uses `input == "SLEEP"`
  exact match).

The existing `testParseUnknownCommand` (`:46-49`, sample `"UNKNOWN_CMD"`) is
unaffected — `"SLEEP"` is no longer unknown, but no existing test used
`"SLEEP"` as its unknown sample. The existing `testParseTransferCompleteCommand`
(`:39-44`) is unaffected. No regression.

> The full `GOING_TO_SLEEP` emit + teardown sequence cannot be host-unit-tested
> because it calls `NimBLEDevice::deinit(true)` and `esp_deep_sleep_start()`
> (hardware-only). That coverage is provided by the bleak E2E witnesses in §6.

#### Build & test commands

- Firmware build: `pio run` (or `./build.sh build`).
- Test suites: `./build.sh` (compiles native Unity suites without upload).
- Format: `clang-format -i esp32-s3/src/main.cpp
  esp32-s3/lib/BleConnectivity/BleCommandParser.{h,cpp}
  esp32-s3/include/Config.h` then `clang-format --dry-run --Werror` on the same
  set, against the repo `.clang-format`.
- Full validation after implementation: `./test.sh all` (firmware + lint, fail
  on HIGH defects) and `./test.sh e2e` (E2E witnesses). Results recorded in
  `features/2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status/negotiation.log`
  as `tested:` and `e2e_tested:` lines.

### 4.9 Defensive-programming / guardrail checklist

- ✓ No ISR introduced (matches `esp32-s3/AGENTS.md`; BLE/Wi-Fi stack is not
  ISR-safe). All timing is `millis()` + `delay()`.
- ✓ No blocking call added inside the BLE write callback — `case SLEEP:` only
  sets a `volatile bool` and returns (mirrors `TRANSFER_COMPLETE` at `:114`).
- ✓ `esp_err_t` returns: the reused `httpServer::stop`, `mdnsManager::stop`,
  `wifiManager::disconnect`, `NimBLEDevice::deinit(true)`,
  `configureExt1Wakeup()` already handle / ignore errors internally; no new
  unchecked return.
- ✓ Watchdog de-init happens once in `setup()` — the shutdown path is
  watchdog-free; no `esp_task_wdt_reset()` needed in the flush `delay(200)`.
- ✓ `Serial.flush()` inside `enterDeepSleep()` (`main.cpp:256`) guarantees the
  pre-sleep log lines reach the host before `esp_deep_sleep_start()`.
- ✓ `enum class CommandType` (not raw int) — extended, not replaced; the
  `default:` branch in `handleBleCommand` still catches `UNKNOWN`.

## 5. Commit Plan

Ordered, atomic Conventional Commit subjects (≤50 chars) plus one sentence on
contents. Each commit leaves the tree buildable.

1. `feat(ble): parse SLEEP command opcode`
   — Adds `CommandType::SLEEP` to `BleCommandParser.h`, the exact-match
   `parse("SLEEP")` branch in `BleCommandParser.cpp`, and the
   `testParseSleepCommand` + `testParseSleepExactOnly` Unity cases. No
   behavior change yet — the new enum value is unused in `main.cpp` until
   commit 3.

2. `feat(config): add SLEEP/GOING_TO_SLEEP tokens + 120s idle`
   — Adds `cfg::BLE_PAYLOAD_SLEEP`, `cfg::BLE_PAYLOAD_GOING_TO_SLEEP`,
   `cfg::SLEEP_NOTIFY_FLUSH_MS` and changes `cfg::IDLE_TIMEOUT_MS` from
   300000 to 120000 in `Config.h`. Standalone constant definitions; no
   consumer change until commit 3. Unit tests that assert the exact
   `IDLE_TIMEOUT_MS` value (if any) are updated in the same commit.

3. `feat(ble): emit GOING_TO_SLEEP before deep sleep`
   — Adds the unified `enterDeepSleepWithNotice()` to `main.cpp`, the
   `s_sleepNoticeRequested` flag, `case SLEEP:` in `handleBleCommand`,
   routes the idle-timeout branch through `enterDeepSleepWithNotice()`, and
   adds the `bleak_conftest.py` payload constants. Leaves the
   `TRANSFER_COMPLETE` path and the long-press window-elapsed path
   unchanged (no `GOING_TO_SLEEP`). This commit makes the device emit the
   notice; the E2E witnesses land in commit 4.

4. `test(e2e): cover GOING_TO_SLEEP + SLEEP + heartbeat`
   — Adds the six bleak-only E2E witnesses under
   `tests/e2e/02_nominal_capture/` and `tests/e2e/03_robustness_and_limits/`
   (idle-timeout notice, manual `SLEEP`, PING-resets-inactivity,
   exactly-once notice, no-subscriber-still-sleeps,
   `TRANSFER_COMPLETE`-no-regression). All tagged `pytest.mark.bleak` so
   `./test.sh e2e simulate` skips them.

After all four commits: `./test.sh all` (firmware + lint) and
`./test.sh e2e` (bleak witnesses). Any failures are fixed before the feature
is marked implemented; results are documented in `negotiation.log` as
`tested:` and `e2e_tested:` lines (the log is implementation-phase only and
is not created by this review step).

## 6. E2E Test Plan

All tests live under `esp32-s3/tests/e2e/` and use the `bleak` real-hardware
fixtures from `bleak_conftest.py` (`real_ble_device`, `status_collector`,
`StatusNotificationCollector` at `:75-106`, constants at `:30-36`). Every test
in this section is tagged `pytest.mark.bleak` and is deselected by
`./test.sh e2e simulate` (the `not bleak` marker). They are run via
`./test.sh e2e real` (or `both`). Wokwi-serial-only coverage is not possible
for this feature because `loop()` is compiled out under `WOKWI_SIMULATION`
(see §3 "Wokwi divergence"); the diverged `while (true) { simulateDeepSleep();
capturePhoto(); }` loop in `setup()` (`main.cpp:313-324`) never reaches the
idle-timeout or `SLEEP` paths.

Add `PAYLOAD_SLEEP = b"SLEEP"` and `PAYLOAD_GOING_TO_SLEEP = "GOING_TO_SLEEP"`
to `bleak_conftest.py` (single source of truth for the witnesses below).

### 01_system_ready/

No new tests in this directory for this feature. The cold-boot path is
unchanged and already covered by `test_cold_boot_sleeps.py`. (The pre-sleep
notice is a shutdown-time behavior, not a boot-time behavior.)

### 02_nominal_capture/

#### `02_nominal_capture/test_idle_timeout_emits_going_to_sleep.py`
- **User story**: While the app is connected and subscribed but no longer
  heartbeating, the device waits the 120 s inactivity window, then emits
  `GOING_TO_SLEEP` on the Status characteristic and severs the BLE link.
- **Steps**: `BleakClient(real_ble_device)` → `start_notify(CHAR_STATUS,
  status_collector)` → wait for `LINK_READY` (≤10 s) → write `PING` to
  `CHAR_COMMAND` → wait for `PONG` (confirms link + resets inactivity timer)
  → stop writing anything → poll `status_collector` for `GOING_TO_SLEEP`
  (timeout 130 s, i.e. 120 s window + 10 s slack) → assert link drops
  (`client.is_connected == False` within 5 s of the notice).
- **Assertions**:
  - `PAYLOAD_LINK_READY` received first.
  - `PAYLOAD_PONG` received after the PING write.
  - `PAYLOAD_GOING_TO_SLEEP` received within 130 s of the PONG.
  - `client.is_connected == False` within 5 s of `GOING_TO_SLEEP`.
  - No `Guru Meditation Error` / `panic` / `abort` in any captured output.
- **Note**: 130 s wall-clock per run; acceptable for a bleak-only (not in
  sim CI) witness. If flake observed, raise `issue:` in `negotiation.log`.

#### `02_nominal_capture/test_manual_sleep_command.py`
- **User story**: The app writes `SLEEP` to the Command characteristic; the
  device emits `GOING_TO_SLEEP` once and severs the link within the flush
  window.
- **Steps**: `BleakClient` → `start_notify(CHAR_STATUS, status_collector)`
  → wait for `LINK_READY` → write `PING` → wait for `PONG` (optional link
  sanity) → `client.write_gatt_char(CHAR_COMMAND, PAYLOAD_SLEEP,
  response=True)` → poll `status_collector` for `GOING_TO_SLEEP` (≤10 s)
  → assert disconnect (`client.is_connected == False` within 5 s).
- **Assertions**:
  - `PAYLOAD_GOING_TO_SLEEP` received within 10 s of the `SLEEP` write.
  - `client.is_connected == False` within 5 s of the notice.
  - No crash indicator.

### 03_robustness_and_limits/

#### `03_robustness_and_limits/test_ping_resets_inactivity.py`
- **User story**: A steady heartbeat (PING cadence 30 s) keeps the device
  awake past the 120 s inactivity window; the device must NOT sleep while
  the app is actively heartbeating.
- **Steps**: `BleakClient` → `start_notify(CHAR_STATUS, status_collector)`
  → wait for `LINK_READY` → loop for 150 s: every 30 s write `PING` and
  confirm `PONG` arrives → assert `client.is_connected` is still `True` at
  150 s → assert `PAYLOAD_GOING_TO_SLEEP` NOT in `status_collector.notifications`
  → optionally write `SLEEP` to end the session cleanly.
- **Assertions**:
  - `client.is_connected == True` after 150 s (well past the 120 s window).
  - `PAYLOAD_GOING_TO_SLEEP` not received during the 150 s.
  - A `PONG` follows each `PING` (no link regression).
- **Note**: 150 s wall-clock; bleak-only.

#### `03_robustness_and_limits/test_going_to_sleep_only_once.py`
- **User story**: `GOING_TO_SLEEP` is emitted exactly once per sleep
  transition; no duplicate notice and no spurious notice after the link
  tears.
- **Steps**: `BleakClient` → `start_notify(CHAR_STATUS, status_collector)`
  → wait for `LINK_READY` → write `SLEEP` → collect all notifications for
  10 s (or until disconnect) →
  `assert status_collector.notifications.count(PAYLOAD_GOING_TO_SLEEP) == 1`.
- **Assertions**:
  - Exactly one `GOING_TO_SLEEP` in the collected notifications.
  - No second `GOING_TO_SLEEP` after the link drops (collector stops
    receiving on disconnect).
  - `client.is_connected == False` within 5 s of the single notice.

#### `03_robustness_and_limits/test_no_subscriber_still_sleeps.py`
- **User story**: Even with no central subscribed to the Status
  characteristic, the device still sleeps on a `SLEEP` command — the
  `GOING_TO_SLEEP` notify is silently dropped, but the teardown + deep
  sleep proceeds; the only externally observable effect is the BLE link
  dropping.
- **Steps**: `BleakClient(real_ble_device)` → do **NOT** call
  `start_notify` (no Status subscriber) → write `SLEEP` to
  `CHAR_COMMAND` (`response=True`) → poll `client.is_connected` until
  `False` (timeout 10 s) → assert the client reported disconnected within
  the flush+teardown window.
- **Assertions**:
  - `client.is_connected == False` within 10 s of the `SLEEP` write.
  - (No notification assertion is possible — there is no subscriber. This
    is the explicit no-subscriber-still-sleeps behavior documented in §4.7.)
- **Note**: This witness is feasible with bleak because the `BleakClient`
  can hold a GATT connection without subscribing to a specific
  characteristic. If a bleak version / platform makes this flaky, raise
  `issue:` in `negotiation.log` rather than weakening the assertion.

#### `03_robustness_and_limits/test_sleep_does_not_break_transfer_complete.py`
- **User story**: The existing `TRANSFER_COMPLETE` teardown path still works
  and does **not** emit `GOING_TO_SLEEP` — the app receives an abrupt
  disconnect for `TRANSFER_COMPLETE`, distinct from the noticed sleep for
  `SLEEP` / idle-timeout.
- **Steps**: `BleakClient` → `start_notify(CHAR_STATUS, status_collector)`
  → wait for `LINK_READY` → `client.write_gatt_char(CHAR_COMMAND,
  b"TRANSFER_COMPLETE", response=True)` → wait for disconnect (≤10 s,
  reuse the `_wait_for_disconnect` helper pattern at
  `test_long_press_transfer_complete.py:84-87`) → after disconnect, assert
  `PAYLOAD_GOING_TO_SLEEP` is NOT in `status_collector.notifications`
  (only `LINK_READY` should be there).
- **Assertions**:
  - `PAYLINK_LINK_READY` was received (subscription worked).
  - `PAYLOAD_GOING_TO_SLEEP` NOT received before the disconnect.
  - `client.is_connected == False` within 10 s of the `TRANSFER_COMPLETE`
    write.

After implementation: `./test.sh e2e` and record results in `negotiation.log`
as `e2e_tested:` lines.

## 7. Examples

The following reference projects under `esp32-s3/examples/` (referenced in
`esp32-s3/AGENTS.md:101-145`) informed the hardware-constraint analysis for
this feature:

### `Esp32-CamWebsocket` (`esp32-s3/AGENTS.md:104-132`)
- **Path**: `esp32-s3/examples/Esp32-CamWebsocket/`.
- **Relevance**: documents the fixed camera-bus GPIO assignments
  (`Y2_GPIO_NUM = GPIO 5`, plus D0–D7, VSYNC, HREF, PCLK, SDA/SCL). The
  decision to keep the wake-source button on GPIO 0 (not GPIO 4) is driven
  by exactly this — `Config.h:19-20` links the GPIO 4 abandonment to the
  camera's SCCB SDA line that this example documents. This feature touches
  none of the camera pins and introduces no new GPIO; the only pin in play
  is the button, which stays on GPIO 0 / EXT1 ANY_LOW as today.

### `ESP32-S3_work/deep_sleep_test.ino` (`esp32-s3/examples/ESP32-S3_work/`)
- **Path**: `esp32-s3/examples/ESP32-S3_work/deep_sleep_test.ino`.
- **Relevance**: the project's own deep-sleep + wake-source example. Confirms
  `esp_deep_sleep_start()` + `esp_sleep_enable_ext1_wakeup` are the
  idiomatic ESP32-S3 wake-source pattern that `configureExt1Wakeup()`
  (`main.cpp:192-201`) and `enterDeepSleep()` (`main.cpp:251-258`) already
  follow. This feature reuses that path unchanged; the example justifies
  the "no new wake-source logic" decision in §3.

### BLE placeholder (`esp32-s3/AGENTS.md:140-144`)
- **Relevance (negative)**: confirms the project has no pre-existing BLE
  peripheral example to model the heartbeat on; the authoritative BLE
  peripheral implementation is `esp32-s3/lib/BleConnectivity/`
  (`BleConnectivity.cpp:22-44` for the write callback, `:126-137` for the
  Status CCCD subscription, `:280-286` for the `notifyStatus()` helper this
  feature reuses). The placeholder's "Memory limits for BLE stack and
  advertising data" guidance is honored by keeping new per-session state at
  ~2 B and adding zero new advertising payloads / characteristics.

### I2S placeholder (`esp32-s3/AGENTS.md:133-139`)
- **Relevance (negative)**: confirms there is no DMA / ISR-heavy subsystem
  in play. The shutdown path remains poll- + `delay()`-based, matching the
  existing `loop()` discipline; no `attachInterrupt()` anywhere in the new
  code (consistent with `esp32-s3/AGENTS.md` and the long-press feature's
  no-ISR constraint).

## 8. Risks & Mitigations

- **Risk: a concurrency race between the BLE write callback (SLEEP) and
  the loop()'s idle-timeout check both entering the shutdown sequence.**
  - **Mitigation**: the `SLEEP` write callback only sets
    `s_sleepNoticeRequested = true` and returns (mirrors the existing
    `shutdownRequested` pattern); the unified `enterDeepSleepWithNotice()`
    runs only from `loop()`, which is not re-entrant. Both the idle-timeout
    and the `SLEEP`-requested checks live in the same `loop()` iteration
    and are mutually ordered; once `enterDeepSleepWithNotice()` calls
    `esp_deep_sleep_start()` it never returns, so the sequence executes at
    most once per boot. The defensive `s_goingToSleepEmitted` flag is a
    belt-and-braces guard. Code review gate: grep the diff for any direct
    call to `enterDeepSleepWithNotice()` from outside `loop()`.

- **Risk: the no-subscriber case silently drops `GOING_TO_SLEEP`, so the app
  sees an abrupt disconnect instead of `SLEEPING`.**
  - **Mitigation**: documented behavior, not a defect (§4.7). The contract
    in `gatt-profile.yaml:50-55` says `GOING_TO_SLEEP` is emitted "before
    the device tears down the BLE radio"; delivery to an unsubscribed
    central is best-effort by BLE GATT design. The app's fallback to
    `DISCONNECTED` is the agreed behavior (feature.md §2).

- **Risk: the existing `onDisconnect` callback
  (`BleConnectivity.cpp:94-116`) calls `NimBLEDevice::getAdvertising()->start()`
  after `NimBLEDevice::deinit(true)` runs in the shutdown path, potentially
  touching a freed stack.**
  - **Mitigation**: this is the *existing* `TRANSFER_COMPLETE` behavior
    (`main.cpp:438`), already shipping; the unified notice path mirrors the
    same `deinit(true)` call. No new risk is introduced. If a crash surfaces
    during implementation, the implementer MUST append an `issue:` line to
    `negotiation.log` (file: `BleConnectivity.cpp` / `onDisconnect`;
    contract ref: `gatt-profile.yaml` Baby Control service) and pause for
    `main` to resolve per the `implement-feature` workflow — the device
    MUST NOT silently deviate from `/contracts`.

- **Risk: lowering `IDLE_TIMEOUT_MS` from 300000 → 120000 shortens the
  existing cold-boot / photo-wake sessions from 5 min to 2 min.**
  - **Mitigation**: this is the explicit contract (feature.md §2 pins the
    inactivity window at 120 s). The app, when connected, heartbeats every
    30 s and keeps the device awake indefinitely; when the app abandons,
    the device sleeps within ~2 min. Long-press promotion
    (`LongPressWindow → PhotoWake`, `main.cpp:61-67`) stays meaningful
    because it switches the *trigger* (window-cap-from-threshold →
    idle-from-last-activity), not the absolute value. Documented in §3 and
    §4.3.

- **Risk: `delay(200)` blocking the main task during the flush window.**
  - **Mitigation**: the BLE controller ships the queued `GOING_TO_SLEEP`
    PDU from the NimBLE host task / controller regardless of the main
    task blocking on `delay()`. 200 ms is bounded (configurable via
    `SLEEP_NOTIFY_FLUSH_MS`); watchdog is already de-initialized; nothing
    else runs in the shutdown path. See §4.3 for the full rationale and
    the interpretation of feature.md's "non-blocking" wording.

- **Risk: build / lint regression from new code.**
  - **Mitigation**: `clang-format -i` on the changed files, then
    `clang-format --dry-run --Werror`; `pio run` for the firmware build;
    `./build.sh` for the native test suites; `./test.sh all` for the full
    CI gate (firmware + lint, fail on HIGH defects). All must pass before
    implementation is marked complete.