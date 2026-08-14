#include <Arduino.h>
#include <NimBLEDevice.h>
#include <SD_MMC.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include <array>

#include "BleCommandParser.h"
#include "BleConnectivity.h"
#include "ButtonPress.h"
#include "CameraHandler.h"
#include "Config.h"
#include "DeepSleep.h"
#include "HttpServer.h"
#include "Logger.h"
#include "MdnsManager.h"
#include "PhotoStore.h"
#include "RgbLed.h"
#include "Storage.h"
#include "USBMscManager.h"
#include "WifiManager.h"
#include "driver/rtc_io.h"
#include "esp_sleep.h"
#include "esp_task_wdt.h"

RTC_DATA_ATTR int32_t operationalBootCount = 0;

static constexpr gpio_num_t BUTTON_GPIO = static_cast<gpio_num_t>(cfg::ButtonPins::BUTTON);

// Connectivity mode keeps the device awake to serve BLE provisioning + HTTP.
// `s_shutdownRequest` is set from the BLE write callbacks (TRANSFER_COMPLETE,
// SLEEP) and consumed in loop(), so the BLE stack is never torn down from
// inside its own callback. `lastActivityMs` drives the idle-timeout deep sleep.
//
// `s_connectivityMode` selects the idle timeout used by `loop()`:
//   - ColdBoot       : not a button wake; existing connectivity behavior.
//   - PhotoWake      : short-press wake; photo captured, 5 min idle.
//   - LongPressWindow: long-press wake; 2 min BLE advertising window, anchored
//                      at the threshold-crossing instant via `s_modeStartMs`.
// On ANY BLE write during LongPressWindow — PING included — the device
// promotes to PhotoWake for the rest of the session (see noteBleActivity):
// the window bounds waiting for someone to connect, and ends when they do.
enum class ConnectivityMode : uint8_t {
    ColdBoot,
    PhotoWake,
    LongPressWindow,
};

// Deferred shutdown request set by BLE command callbacks and consumed in
// loop(). Tearing radios down from inside a GATT write callback would free
// the BLE stack from its own callback (use-after-free), so the callbacks only
// record which shutdown was asked for. Funneling every path through loop()
// keeps the shutdown sequence single-threaded — `esp_deep_sleep_start()`
// never returns, so the "exactly once" guarantee is structural, not
// mutex-based.
enum class ShutdownRequest : uint8_t {
    None,
    TransferComplete,  // fast teardown, no GOING_TO_SLEEP (contract)
    SleepWithNotice,   // SLEEP command — emit GOING_TO_SLEEP first
};
static volatile ShutdownRequest s_shutdownRequest = ShutdownRequest::None;
static volatile uint32_t lastActivityMs = 0;
static ConnectivityMode s_connectivityMode = ConnectivityMode::ColdBoot;
static uint32_t s_modeStartMs = 0;

// Single source of truth for the ACTIVE control channel (feature.md §2.2 /
// contracts: BLE TRANSPORT:<kind> + HTTP DeviceStatus.current_transport).
// `wifiManager::transportKind()` answers only the Wi-Fi side (wifi_*|idle) —
// the `ble` kind is surfaced ONLY via this enum, closing the gap noted in
// esp32_spec.md §4.1. Updated on every transport transition by
// setActiveTransport(), which also emits the TRANSPORT:<kind> Status token so
// the token becomes an authoritative transition signal (not only a STATUS
// query reply — esp32_spec §4.1). The HTTP `GET /status` handler samples the
// current value (§4.4.2) for DeviceStatus.current_transport.
enum class ActiveTransport : uint8_t {
    Idle,
    BleActive,
    WifiSta,
    WifiAp,
    WifiHotspot,
};
// Written from loop() (Wi-Fi FSM / switch execution) AND from the NimBLE host
// task (noteBleActivity on a Command write); read from both plus the HTTP
// handlers. `volatile` keeps every reader going to memory instead of caching
// the value across a call the compiler thinks cannot change it.
static volatile ActiveTransport s_activeTransport = ActiveTransport::Idle;

static const char* activeKindOf(ActiveTransport kind) {
    switch (kind) {
        case ActiveTransport::BleActive:
            return "ble";
        case ActiveTransport::WifiSta:
            return "wifi_sta";
        case ActiveTransport::WifiAp:
            return "wifi_ap";
        case ActiveTransport::WifiHotspot:
            return "wifi_hotspot";
        case ActiveTransport::Idle:
        default:
            return "idle";
    }
}

// True for any of the Wi-Fi kinds — the "is Wi-Fi the active control channel"
// test used by the SWITCH:wifi no-op ack and the teardown decision.
static bool isWifiTransport(ActiveTransport kind) {
    return kind == ActiveTransport::WifiSta || kind == ActiveTransport::WifiAp ||
           kind == ActiveTransport::WifiHotspot;
}
// External linkage so HttpServer::handleStatus (POST /status / GET /status in
// the feature) reports `current_transport` consistently with the BLE
// `TRANSPORT:<kind>` emit, including the `ble` kind (the gap wifiManager::
// transportKind() cannot close — esp32_spec §4.1).
const char* activeTransportKind() { return activeKindOf(s_activeTransport); }

// True iff a SWITCH is in flight (s_pendingSwitch != None). Defined after the
// PendingSwitch enum (below). Used by the handleBleCommand SWITCH arm and the
// HTTP `POST /transport` handler (§5 #12) to reject a second switch
// mid-SWITCHING without aborting the in-flight switch (feature.md §2.3.1
// re-entrancy — BLE emits SWITCH_FAILED:<2nd-kind>; HTTP 409
// {"error":"SWITCH_IN_PROGRESS"}).
bool transportSwitchPending();

// Update s_activeTransport and, on change, emit TRANSPORT:<kind> on the Status
// characteristic. Invoked from either the NimBLE host task (Command writes)
// or loop() (Wi-Fi FSM / switch execution); bleConnectivity::notifyTransport
// uses pStatusChar->notify() which is async-safe and already used from both.
// The transition is logged with the Core-ID so the E2E serial assertions
// (esp32_spec §6) can verify every radio-side thing ran on Core 0.
static void setActiveTransport(ActiveTransport newKind, const char* reason) {
    if (newKind == s_activeTransport) {
        return;
    }
    const ActiveTransport old = s_activeTransport;
    s_activeTransport = newKind;
    LOG_INFO(TAG_SYS, "transport %s -> %s (core=%d, %s)", activeKindOf(old), activeKindOf(newKind),
             static_cast<int>(xPortGetCoreID()), reason);
    bleConnectivity::notifyTransport(activeTransportKind());
}

// Awake-path button state (see handleButtonWhileAwake). `s_buttonArmed` marks a
// press being measured; `s_awaitButtonRelease` blanks the pad after a press has
// been classified so a still-held button cannot immediately re-fire.
static bool s_buttonArmed = false;
static bool s_awaitButtonRelease = false;

// Set from the NimBLE host task (GATT write callback), consumed on loop()
// which posts to the Core-1 photo_capture task. Camera + SD work must NOT run
// on the host task — its stack is 8 KB (CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE)
// and already carries ~1 KB of logger frames. Funneling every capture through
// the dedicated task also makes "capture attempts are serialised" structural.
static volatile bool s_captureRequested = false;
static volatile bool s_captureInFlight = false;
// Latched by usbMsc's camera gate while a USB host owns the SD card. Written on
// loopTask, read on both cores, so it must not be cached in a register.
static volatile bool s_captureBlocked = false;
// Result of the most recent Core-1 attempt, published by runCaptureAttempt()
// before the done semaphore is given. Read on Core 0 by the `POST /capture`
// handler, which is the only consumer (BLE learns the outcome via
// notifyPhotoResult instead).
static volatile bool s_lastCaptureOk = false;
static volatile uint32_t s_lastCaptureId = 0;
static TaskHandle_t s_captureTaskHandle = nullptr;
static SemaphoreHandle_t s_captureDoneSem = nullptr;
#if LOG_ENABLE_FILE
static bool s_loggerFileStarted = false;
#endif

// Deferred Wi-Fi / scan work. CONNECT / START_AP / HOTSPOT / SCAN_WIFI must
// NOT run on the NimBLE host task: its stack is only ~4 KB (see
// CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE), and `logger::log` alone parks ~1 KB of
// arrays on the frame. Mirror the ShutdownRequest pattern: GATT onWrite only
// queues; loop() polls the non-blocking WifiManager FSM.
enum class PendingWifiOp : uint8_t {
    None,
    Connect,
    StartAp,
    Hotspot,
    ScanWifi,    // on request only — the BLE SCAN_WIFI command, nothing else
};
static volatile PendingWifiOp s_pendingWifiOp = PendingWifiOp::None;
static String s_pendingWifiSsid;
static String s_pendingWifiPassword;
// In-flight radio work (connect/scan). Kept until poll reaches a terminal state
// so queueWifiOp rejects overlapping requests and loop() can yield each tick.
static PendingWifiOp s_activeWifiOp = PendingWifiOp::None;
static const char* s_bringUpLabel = "STA";

// Pending transport switch (esp32_spec §4.3). Set in handleBleCommand's SWITCH
// arm (NimBLE host task) and consumed by loop()'s Wi-Fi FSM success/fail paths
// and processPendingSwitch():
//   * BleWaiting — SWITCH:ble over BLE / HTTP sets this; processPendingSwitch
//     tears Wi-Fi down + re-advertises BLE and polls bleConnectivity::
//     isLinkReadyEmitted() bounded by BLE_SWITCH_WAIT_LINK_READY_MS. On
//     LINK_READY → setActiveTransport(BleActive). On timeout →
//     SWITCH_FAILED:ble + revert to the mode the switch started from.
//   * BleReverting — after a SWITCH:ble timeout, returns the device to its
//     origin mode (feature.md: a failed mode change returns the device to the
//     mode it started in, in the link itself). A STA/HOTSPOT origin is
//     rejoined from the RAM-only session snapshot below; a SoftAP origin (or
//     a failed rejoin) raises SoftAP. s_revertStage bounds the ladder; the
//     terminal failure is an explicit SWITCH_FAILED:ble.
// (The former Wifi enumerator is gone with SWITCH:wifi: it meant "rejoin the
// stored network", and nothing is stored — both SWITCH:wifi and POST
// /transport wifi refuse outright.)
// The explicit re-entrancy guard is §5 #7; the in-flight-work (capture/upload)
// rejection is §5 #8; full inactive-radio teardown #9; HTTP POST /transport #12.
enum class PendingSwitch : uint8_t {
    None,
    BleWaiting,
    BleReverting,
};
static volatile PendingSwitch s_pendingSwitch = PendingSwitch::None;
// Sub-state for BleWaiting/BleReverting (read/written from loop() only — Core 0).
static uint32_t s_switchBleWaitStartMs = 0;

// RAM-only session memory for revert-on-failure. Never persisted: nothing
// about a connection survives a power cycle. The snapshot holds the last
// SUCCESSFUL STA/HOTSPOT join of this power cycle (overwritten on each), so a
// failed SWITCH:ble can put the link back where it started even though NVS
// holds nothing.
static String s_sessionWifiSsid;
static String s_sessionWifiPassword;
static wifiManager::WifiMode s_sessionWifiMode = wifiManager::WifiMode::IDLE;
// The Wi-Fi mode the in-flight SWITCH:ble started from (IDLE when none).
static wifiManager::WifiMode s_switchOriginMode = wifiManager::WifiMode::IDLE;
// Bounds the revert ladder: origin rejoin (at most once) → SoftAP recovery
// (at most once) → terminal SWITCH_FAILED:ble.
enum class RevertStage : uint8_t { None, OriginRejoin, SoftApRecovery };
static RevertStage s_revertStage = RevertStage::None;

bool transportSwitchPending() { return s_pendingSwitch != PendingSwitch::None; }

// True iff a capture or an HTTP upload is in flight — feature.md §2.3.1
// Lock/Busy. A SWITCH:<kind> arriving while this is true is REJECTED: the
// in-flight op is NOT aborted, the active transport is unchanged, no
// SWITCHING: is emitted. BLE emits SWITCH_FAILED:<kind>; HTTP responds 409
// {"error":"CAPTURE_IN_PROGRESS"} / {"error":"UPLOAD_IN_PROGRESS"} (§5 #12).
bool transportCaptureOrUploadInFlight() { return s_captureInFlight || httpServer::isUploading(); }

// Set from NimBLE onDisconnect; consumed in loop() to tear down Wi-Fi/HTTP/mDNS
// when the app leaves. Also aborts an in-flight CONNECT that finishes after the
// central is already gone.
static volatile bool s_bleCentralGone = false;

// Any Command write proves the app is still there, so it defers the idle
// timeout. Registered as bleConnectivity's ActivityCallback, which onWrite
// invokes for EVERY write — including the PING keep-alive, answered inside
// onWrite and deliberately never routed to handleBleCommand. Without this a
// heartbeating app was deep-slept out from under after cfg::IDLE_TIMEOUT_MS,
// which is exactly what the heartbeat exists to prevent (feature.md §2).
//
// It is also the ONLY Idle → BleActive transition, which is why the callback
// must fire on every write and not just on PING: emitting `TRANSPORT:ble` here
// closes the gap that `wifiManager::transportKind()` only filled with
// `wifi_*|idle`, and it is what makes the SWITCH:ble no-op guard and HTTP
// `current_transport` describe the channel the app is actually using rather
// than reporting `idle` over a live BLE link.
void noteBleActivity() {
    lastActivityMs = millis();
    if (s_activeTransport == ActiveTransport::Idle) {
        setActiveTransport(ActiveTransport::BleActive, "first BLE activity");
    }
    // The advertising window bounds WAITING FOR SOMEONE TO CONNECT, and ends
    // when they do (feature.md §2). Any write — PING included, which is why
    // this lives here and not in handleBleCommand (PING short-circuits inside
    // onWrite and never reaches it) — proves a live session, so the session
    // graduates to the full connectivity idle timeout. Without this, a
    // heartbeat-only session kept LongPressWindow's stale s_modeStartMs and
    // slept INSTANTLY, notice-free, the moment the central dropped.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        s_connectivityMode = ConnectivityMode::PhotoWake;
        LOG_INFO(TAG_SYS,
                 "BLE activity during advertising window: "
                 "promoting to full connectivity mode (idle timeout %lu ms)",
                 static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
    }
}

// Same role as noteBleActivity for the LAN path — HTTP traffic also counts as
// liveness so an actively-used device is not deep-slept while BLE is quiet.
void noteHttpActivity() {
    lastActivityMs = millis();
    // A phone pulling photos over the SoftAP has no BLE link at all
    // (exclusivity invariant), so HTTP traffic is the only thing that can
    // prove the AP is still wanted. No-ops unless the current mode is AP.
    wifiManager::noteApActivity();
}

// Flag Wi-Fi teardown for loop(). Must not touch WiFi/HTTP/mDNS here.
void noteBleCentralDisconnected() { s_bleCentralGone = true; }

// Drop HTTP + mDNS + Wi-Fi after the BLE central leaves. BLE advertising is
// already restarted inside onDisconnect — only the LAN path goes down. After
// the teardown the device has no central and no Wi-Fi, so the active
// transport is `idle` (a transient gap — a re-connect or a future SWITCH
// re-establishes `ble`/`wifi_*`). Per esp32_spec §4.1 the Wi-Fi teardown
// transition is `BleActive` if a BLE central is still connected, `Idle`
// otherwise; on this path the central has already gone → Idle.
// Session bookkeeping shared by BOTH outcomes of a BLE central leaving: the
// full Wi-Fi teardown below, and the SoftAP-kept path in
// processBleCentralDisconnect(). Queued work always belongs to the session that
// asked for it, so it dies with that session either way.
// Drop queued AND in-flight Wi-Fi work (CONNECT / START_AP / HOTSPOT / scan).
// The one definition of "abandon the Wi-Fi op": every caller that takes the
// radio away from Wi-Fi goes through it, so the latch set can only ever be
// cleared as a whole.
static void cancelPendingWifiWork() {
    s_pendingWifiOp = PendingWifiOp::None;
    s_activeWifiOp = PendingWifiOp::None;
    s_pendingWifiSsid = "";
    s_pendingWifiPassword = "";
    wifiManager::cancelAsync();
}

static void clearDepartedSessionWifiWork() {
    // A switch belonging to the departed session dies with it. Clearing the
    // Wi-Fi op below removes the only thing that could ever have retired
    // s_pendingSwitch (completeConnectSuccess / failActiveWifiOp both require
    // an active Wi-Fi op), so leaving it set would strand transportSwitchPending()
    // at true and make every later SWITCH fail for the rest of the session.
    s_pendingSwitch = PendingSwitch::None;
    s_switchBleWaitStartMs = 0;
    s_revertStage = RevertStage::None;
    s_switchOriginMode = wifiManager::WifiMode::IDLE;
    // Cancel queued + in-flight connect/scan for the departed session.
    cancelPendingWifiWork();
}

static void tearDownWifiAfterBleDisconnect() {
    LOG_INFO(TAG_SYS, "BLE central gone — disconnecting Wi-Fi / HTTP / mDNS");
    clearDepartedSessionWifiWork();
    httpServer::stop();
    mdnsManager::stop();
    if (wifiManager::getMode() != wifiManager::WifiMode::IDLE) {
        wifiManager::disconnect();
    }
    // BLE advertising already restarted in onDisconnect; restore blue blink.
    rgbLed::onWifiIdle(/*bleCentralConnected=*/false);
    setActiveTransport(ActiveTransport::Idle, "wifi teardown after BLE central gone");
}

// DEFENSIVE-ONLY under the exclusivity invariant: once any Wi-Fi transport is
// active, BLE has been fully torn down (finalizeWifiBringUp), so a live BLE
// central cannot coexist with active Wi-Fi and this path is reachable only in
// the narrow establishing window — the central leaves while a CONNECT /
// START_AP is still in flight, before the bring-up finalises. Within that
// window the pre-existing behaviour is kept:
// STA / HOTSPOT drop on "central left → Wi-Fi down" — those links live on
// someone else's network, were provisioned for one app session, and offer no
// client-presence signal equivalent to softAPgetStationNum() — so a BLE
// disconnect is the only evidence available that nobody is there. A SoftAP
// has that evidence and its own timeout, so it is kept; do not collapse the
// two branches.
static void processBleCentralDisconnect() {
    if (!s_bleCentralGone) {
        return;
    }
    s_bleCentralGone = false;
    clearDepartedSessionWifiWork();
    if (wifiManager::isSoftApActive()) {
        // BLE is only the TRIGGER that raises the SoftAP, not its owner. Once
        // the AP is up it is the app's ONLY route to the device — the phone is
        // on the AP's subnet, hence off whatever network its BLE central shared.
        // Tearing it down here destroyed the journey the AP exists to serve.
        // cfg::SOFTAP_IDLE_TIMEOUT_MS owns the teardown now (processSoftApLifetime).
        LOG_INFO(TAG_SYS, "BLE central gone — SoftAP kept (owns its own timeout)");
        rgbLed::onWifiConnected();  // NOT onWifiIdle — Wi-Fi is still up
        return;
    }
    tearDownWifiAfterBleDisconnect();
}

// True if the central left while a Wi-Fi op was running on loop() AND the
// Wi-Fi surface was dropped. Caller must not leave Wi-Fi/HTTP up for a ghost
// session — unless that Wi-Fi is a SoftAP, which the app reaches without any
// BLE link at all (see processBleCentralDisconnect). DEFENSIVE-ONLY under the
// exclusivity invariant: post-bring-up there is no central left to leave
// (finalizeWifiBringUp tore BLE down), so this only fires when the central
// departs mid-bring-up.
static bool abortWifiIfCentralGone(const char* opLabel) {
    if (!s_bleCentralGone) {
        return false;
    }
    s_bleCentralGone = false;
    if (wifiManager::isSoftApActive()) {
        // A START_AP that completes *after* the central left still hands the app
        // its route in; returning false lets the bring-up finish normally
        // (HTTP + mDNS up, TRANSPORT:wifi_ap emitted).
        LOG_INFO(TAG_SYS, "%s finished after BLE central left — SoftAP kept (owns its own timeout)",
                 opLabel);
        rgbLed::onWifiConnected();
        return false;
    }
    LOG_WARNING(TAG_SYS, "%s finished after BLE central left — dropping Wi-Fi", opLabel);
    tearDownWifiAfterBleDisconnect();
    return true;
}

// SSID scratch lives in BSS — a 20-entry String array on the stack is unsafe on
// the Arduino loop task once scan + logger frames are nested.
static String s_scanSsids[cfg::WIFI_SCAN_MAX_NETWORKS];

static void finishScanNotify(size_t n) {
    size_t budget = bleConnectivity::maxNotifyPayload() - strlen(cfg::BLE_PAYLOAD_NETWORKS) - 1;
    const String csv = wifiManager::buildNetworksCsv(s_scanSsids, n, budget);
    const bool wifiWasUp = wifiManager::isLinkUp();

    // SCAN_DONE leaves the single radio Wi-Fi-biased. A one-shot Status notify
    // here is often dropped (serial still logs NETWORKS:; app never sees it;
    // later PING/PONG works). Snap BLE back to the short adv interval in case a
    // prior CONNECT left the 1000 ms coex params, prefer BT, then notify across
    // several connection events.
    bleConnectivity::onWifiDown();
    wifiManager::preferBleCoex();
    for (uint8_t i = 0; i < cfg::BLE_NETWORKS_NOTIFY_ATTEMPTS; ++i) {
        delay(cfg::BLE_NETWORKS_NOTIFY_GAP_MS);
        bleConnectivity::notifyNetworks(csv);
    }
    if (wifiWasUp) {
        wifiManager::restoreCoex();
        bleConnectivity::onWifiUp();
    } else {
        wifiManager::restoreCoex();
    }

    if (wifiManager::getMode() == wifiManager::WifiMode::STA ||
        wifiManager::getMode() == wifiManager::WifiMode::HOTSPOT ||
        wifiManager::getMode() == wifiManager::WifiMode::AP) {
        rgbLed::onWifiConnected();
    } else {
        rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
    }
}

static void clearActiveWifiOp() {
    s_activeWifiOp = PendingWifiOp::None;
    s_pendingWifiSsid = "";
    s_pendingWifiPassword = "";
}

// Queue radio-heavy work for loop(). Returns false if a prior op is still
// queued or in flight (caller should emit WIFI_FAILED). Store credentials
// before flipping `s_pendingWifiOp` so loop() never observes a half-written slot.
static bool queueWifiOp(PendingWifiOp op, const String& ssid = "", const String& password = "") {
    if (s_pendingWifiOp != PendingWifiOp::None || s_activeWifiOp != PendingWifiOp::None ||
        wifiManager::isAsyncBusy()) {
        LOG_WARNING(TAG_BLE, "Wi-Fi op busy — rejecting new request");
        return false;
    }
    s_pendingWifiSsid = ssid;
    s_pendingWifiPassword = password;
    s_pendingWifiOp = op;
    return true;
}

// Shared STA/AP/HOTSPOT success path: stack up, notify the central, paint LED,
// then retire the BLE radio (exclusivity invariant — see the bottom).
static void finalizeWifiBringUp(const char* connectedModeLabel) {
    mdnsManager::start();
    httpServer::start();
    bleConnectivity::onWifiUp();
    rgbLed::onWifiConnected();
    bleConnectivity::notifyConnected(connectedModeLabel);
    bleConnectivity::notifyWifiReady(wifiManager::getIPAddress());
    // Wi-Fi is now the active control channel (esp32_spec §4.1). The kind
    // derives from the resolved WifiMode so it matches `wifiManager::
    // transportKind()` exactly. Emits TRANSPORT:<kind> via setActiveTransport.
    switch (wifiManager::getMode()) {
        case wifiManager::WifiMode::STA:
            setActiveTransport(ActiveTransport::WifiSta, "wifi bring-up STA");
            break;
        case wifiManager::WifiMode::AP:
            setActiveTransport(ActiveTransport::WifiAp, "wifi bring-up AP");
            break;
        case wifiManager::WifiMode::HOTSPOT:
            setActiveTransport(ActiveTransport::WifiHotspot, "wifi bring-up HOTSPOT");
            break;
        default:
            break;
    }
    // Exclusivity invariant (exclusive-energy-modes): while ANY Wi-Fi
    // transport is active, BLE is fully torn down — no central can connect,
    // and the command surface is HTTP only. This runs on EVERY successful
    // bring-up: BLE CONNECT:, START_AP, HOTSPOT, and the BleReverting
    // revert-to-origin path (teardown() is idempotent, so
    // the uniform call is safe even when a revert already re-inited BLE —
    // the revert lands on Wi-Fi, so BLE goes down with everything else).
    // The mixed model this replaces did not work: with a BLE central
    // connected the shared 2.4 GHz radio is time-sliced by RF coexistence
    // and TCP through the SoftAP mostly blackholes (hardware-observed: 0-1
    // HTTP requests served in ~40 s).
    //
    // The old boot-rejoin hazard ("deinits NimBLE seconds into boot") is now
    // the design: boot rejoin success MEANS High energy — the device is
    // reachable at http://baby.local (mDNS, started above). The ways back to
    // Low energy (BLE) are `POST /transport {"transport":"ble"}` (rebuilds
    // the GATT server via bleConnectivity::init()), the SoftAP teardown path
    // (idle timeout / AP loss → shutdownSoftApSurface restores advertising),
    // the physical long-press escape hatch (handleButtonWhileAwake), and —
    // after an unrecovered STA loss — the idle-timeout deep sleep whose next
    // wake advertises BLE again.
    //
    // Ordering: the success notifies queued above (CONNECTED:, WIFI_READY:,
    // TRANSPORT:wifi_*) MUST be emitted BEFORE teardown() — its notifier
    // quiesce + BLE_NOTIFY_FLUSH_MS window is what flushes those PDUs to the
    // air before NimBLE deinit frees the characteristics.
    if (isWifiTransport(s_activeTransport)) {
        LOG_INFO(TAG_SYS, "wifi active: BLE torn down (exclusive)");
        bleConnectivity::teardown();
    }
}

static void failActiveWifiOp() {
    // CONNECT stretched BLE to coex intervals before WiFi.begin; restore the
    // shorter advertising range when association/DHCP fails while GATT stays.
    bleConnectivity::onWifiDown();
    rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
    if (s_pendingSwitch == PendingSwitch::BleReverting) {
        clearActiveWifiOp();
        if (s_revertStage == RevertStage::OriginRejoin) {
            // The origin network no longer answers — escalate to the one Wi-Fi
            // surface the device can raise unaided, still inside the revert.
            LOG_WARNING(TAG_SYS, "switch ble revert: origin rejoin failed — SoftAP recovery");
            if (queueWifiOp(PendingWifiOp::StartAp)) {
                s_revertStage = RevertStage::SoftApRecovery;
                return;  // stay in BleReverting; the AP bring-up resolves it
            }
        } else {
            LOG_WARNING(TAG_SYS, "switch ble revert: SoftAP recovery failed");
        }
        // Terminal: no transport surface could be raised. Surface the final
        // failure explicitly for an app observing the Status characteristic
        // (BLE is advertising again since the BleWaiting entry).
        s_pendingSwitch = PendingSwitch::None;
        s_revertStage = RevertStage::None;
        s_switchOriginMode = wifiManager::WifiMode::IDLE;
        bleConnectivity::notifySwitchFailed("ble");
        return;
    }
    // Boot rejoin has no central yet — still emit WIFI_FAILED for consistency
    // when a central is (or later becomes) subscribed.
    bleConnectivity::notifyWifiFailed();
    // NO automatic scan fallback. A failed boot rejoin used to queue a full
    // Wi-Fi scan on its own, which is the single biggest source of unrequested
    // radio work: it ran on every wake of a device that had merely drifted out
    // of range of its AP. Scanning is now on-request only — the app asks with
    // SCAN_WIFI over BLE when it is actually provisioning, and WIFI_FAILED
    // above is what tells it the rejoin did not work.
    clearActiveWifiOp();
}

static void completeConnectSuccess() {
    if (abortWifiIfCentralGone(s_bringUpLabel)) {
        clearActiveWifiOp();
        return;
    }
    // Snapshot the credentials of a successful STA/HOTSPOT join before
    // clearActiveWifiOp() wipes the pending slot. RAM only — this is what a
    // failed SWITCH:ble reverts to for the rest of this power cycle.
    {
        const wifiManager::WifiMode mode = wifiManager::getMode();
        if ((mode == wifiManager::WifiMode::STA || mode == wifiManager::WifiMode::HOTSPOT) &&
            s_pendingWifiSsid.length() > 0) {
            s_sessionWifiSsid = s_pendingWifiSsid;
            s_sessionWifiPassword = s_pendingWifiPassword;
            s_sessionWifiMode = mode;
        }
    }
    finalizeWifiBringUp(s_bringUpLabel);
    // Clear any switch-induced pending state — finalizeWifiBringUp has already
    // emitted TRANSPORT:<wifi_*> (setActiveTransport) closing the revert. The
    // re-entrancy guard no longer rejects retries.
    if (s_pendingSwitch == PendingSwitch::BleReverting) {
        s_pendingSwitch = PendingSwitch::None;
        s_switchBleWaitStartMs = 0;
    }
    s_revertStage = RevertStage::None;
    s_switchOriginMode = wifiManager::WifiMode::IDLE;
    clearActiveWifiOp();
}

// Start a queued op (moves pending → active). Returns true if an async poll
// must continue on later loop ticks.
static bool startQueuedWifiOp() {
    PendingWifiOp op = s_pendingWifiOp;
    if (op == PendingWifiOp::None) {
        return false;
    }
    const String ssid = s_pendingWifiSsid;
    const String password = s_pendingWifiPassword;
    s_pendingWifiOp = PendingWifiOp::None;
    s_activeWifiOp = op;

    switch (op) {
        case PendingWifiOp::Connect:
            LOG_INFO(TAG_BLE, "CONNECT starting: %s", ssid.c_str());
            rgbLed::onWifiProvisioning();
            // Stretch BLE intervals *before* WiFi.begin so DHCP gets RF time
            // (assoc alone is not enough — see WIFI_CONNECT timeout under coex).
            bleConnectivity::onWifiUp();
            s_bringUpLabel = "STA";
            if (!wifiManager::beginConnect(ssid, password, wifiManager::WifiMode::STA)) {
                failActiveWifiOp();
                return false;
            }
            return true;

        case PendingWifiOp::Hotspot:
            LOG_INFO(TAG_BLE, "HOTSPOT starting: %s", ssid.c_str());
            rgbLed::onWifiProvisioning();
            bleConnectivity::onWifiUp();
            s_bringUpLabel = "HOTSPOT";
            if (!wifiManager::beginConnect(ssid, password, wifiManager::WifiMode::HOTSPOT)) {
                failActiveWifiOp();
                return false;
            }
            return true;

        case PendingWifiOp::StartAp:
            LOG_INFO(TAG_BLE, "START_AP executing");
            rgbLed::onWifiProvisioning();
            if (wifiManager::startSoftAP()) {
                s_bringUpLabel = "AP";
                completeConnectSuccess();
            } else {
                failActiveWifiOp();
            }
            return false;

        case PendingWifiOp::ScanWifi:
            LOG_INFO(TAG_BLE, "SCAN_WIFI starting");
            rgbLed::onWifiProvisioning();
            if (!wifiManager::beginScan()) {
                finishScanNotify(0);
                clearActiveWifiOp();
                return false;
            }
            return true;

        case PendingWifiOp::None:
            return false;
    }
    return false;
}

// SWITCH:ble state machine — esp32_spec §4.3, R1 #2 + R2 #1. Runs from loop()
// only (Core 0). The BLE/HTTP arm sets s_pendingSwitch = BleWaiting and emits
// SWITCHING:ble; this dispatcher tears Wi-Fi down (R2 #1), re-advertises BLE,
// and polls bleConnectivity::isLinkReadyEmitted() bounded by
// cfg::BLE_SWITCH_WAIT_LINK_READY_MS (≤ 30 s cap). On LINK_READY →
// setActiveTransport(BleActive). On timeout → SWITCH_FAILED:ble + transition
// to BleReverting: rejoin the origin STA/HOTSPOT from the RAM session
// snapshot when there is one, else raise SoftAP; failActiveWifiOp escalates
// a failed rejoin to SoftAP and ends the ladder with a terminal
// SWITCH_FAILED:ble.
static void processPendingSwitch() {
    switch (s_pendingSwitch) {
        case PendingSwitch::None:
            return;
        case PendingSwitch::BleWaiting: {
            // First-time entry: tear Wi-Fi down + re-advertise BLE, arm timer.
            if (s_switchBleWaitStartMs == 0) {
                httpServer::stop();
                mdnsManager::stop();
                // Cancel any queued/in-flight Wi-Fi op (e.g. an in-progress
                // CONNECT) before disconnecting. NOT the full
                // clearDepartedSessionWifiWork: s_pendingSwitch is the switch
                // being serviced right here and must survive.
                cancelPendingWifiWork();
                if (wifiManager::getMode() != wifiManager::WifiMode::IDLE) {
                    wifiManager::disconnect();  // logs "Wi-Fi disconnected"
                }
                // init() is idempotent if BLE is already alive (pre-#9 state);
                // post-#9 the prior R2 #1 teardown deinit'd NimBLE and init()
                // rebuilds it. startAdvertising() is idempotent too.
                bleConnectivity::init();
                bleConnectivity::startAdvertising();
                rgbLed::onBleDisconnected();  // back to advertising blink
                s_switchBleWaitStartMs = millis();
                LOG_INFO(TAG_SYS,
                         "switch ble START — Wi-Fi torn down, re-advertising BLE (core=%d)",
                         static_cast<int>(xPortGetCoreID()));
                return;  // next loop tick polls isLinkReadyEmitted
            }
            if (bleConnectivity::isLinkReadyEmitted()) {
                setActiveTransport(ActiveTransport::BleActive, "SWITCH:ble LINK_READY");
                s_pendingSwitch = PendingSwitch::None;
                s_switchBleWaitStartMs = 0;
                s_revertStage = RevertStage::None;
                s_switchOriginMode = wifiManager::WifiMode::IDLE;
                LOG_INFO(TAG_SYS, "switch ble SUCCESS (core=%d)",
                         static_cast<int>(xPortGetCoreID()));
                return;
            }
            if (millis() - s_switchBleWaitStartMs > cfg::BLE_SWITCH_WAIT_LINK_READY_MS) {
                LOG_WARNING(TAG_SYS, "switch ble timeout (core=%d, waited %lu ms)",
                            static_cast<int>(xPortGetCoreID()),
                            static_cast<unsigned long>(cfg::BLE_SWITCH_WAIT_LINK_READY_MS));
                bleConnectivity::notifySwitchFailed("ble");
                s_switchBleWaitStartMs = 0;
                // Revert to the mode the switch started from (feature.md: a
                // failed mode change returns the device to the mode it started
                // in — in the link itself). A STA/HOTSPOT origin is rejoined
                // from the RAM session snapshot; a SoftAP origin (or a missing
                // snapshot) raises the AP directly. failActiveWifiOp's
                // BleReverting arm escalates a failed rejoin to SoftAP.
                //
                // BleReverting is only entered if a Wi-Fi op actually STARTED.
                // Nothing else can clear it — completeConnectSuccess and
                // failActiveWifiOp are both reachable only from pollActiveWifiOp
                // with an active op, and this dispatcher's BleReverting arm is a
                // no-op — so setting it with both queue attempts refused would
                // strand transportSwitchPending() at true and lock the device
                // out of every transport until a power cycle.
                const bool originWasJoin =
                    (s_switchOriginMode == wifiManager::WifiMode::STA ||
                     s_switchOriginMode == wifiManager::WifiMode::HOTSPOT) &&
                    s_sessionWifiSsid.length() > 0;
                if (originWasJoin &&
                    queueWifiOp(s_sessionWifiMode == wifiManager::WifiMode::HOTSPOT
                                    ? PendingWifiOp::Hotspot
                                    : PendingWifiOp::Connect,
                                s_sessionWifiSsid, s_sessionWifiPassword)) {
                    s_revertStage = RevertStage::OriginRejoin;
                    s_pendingSwitch = PendingSwitch::BleReverting;
                } else if (queueWifiOp(PendingWifiOp::StartAp)) {
                    s_revertStage = RevertStage::SoftApRecovery;
                    s_pendingSwitch = PendingSwitch::BleReverting;
                } else {
                    s_pendingSwitch = PendingSwitch::None;
                    s_revertStage = RevertStage::None;
                    LOG_ERROR(TAG_SYS,
                              "switch ble revert: Wi-Fi queue refused both rejoin "
                              "and SoftAP — abandoning revert (core=%d)",
                              static_cast<int>(xPortGetCoreID()));
                }
                return;
            }
            return;
        }
        case PendingSwitch::BleReverting:
            // Wi-Fi STA revert is driven by pollActiveWifiOp; the success/fail
            // hooks (completeConnectSuccess / failActiveWifiOp) clear the
            // pending state. Nothing to poll here.
            return;
    }
}

static void pollActiveWifiOp() {
    if (s_activeWifiOp == PendingWifiOp::None) {
        return;
    }

    switch (s_activeWifiOp) {
        case PendingWifiOp::Connect:
        case PendingWifiOp::Hotspot: {
            const wifiManager::AsyncPoll r = wifiManager::pollConnect();
            if (r == wifiManager::AsyncPoll::InProgress) {
                return;
            }
            if (r == wifiManager::AsyncPoll::Idle) {
                // cancelAsync() already ran (BLE tear-down) — do not emit WIFI_FAILED.
                clearActiveWifiOp();
                return;
            }
            if (r == wifiManager::AsyncPoll::Succeeded) {
                completeConnectSuccess();
            } else {
                failActiveWifiOp();
            }
            return;
        }

        case PendingWifiOp::ScanWifi: {
            size_t written = 0;
            const wifiManager::AsyncPoll r =
                wifiManager::pollScan(s_scanSsids, cfg::WIFI_SCAN_MAX_NETWORKS, &written);
            if (r == wifiManager::AsyncPoll::InProgress) {
                return;
            }
            if (r == wifiManager::AsyncPoll::Idle) {
                clearActiveWifiOp();
                return;
            }
            finishScanNotify(r == wifiManager::AsyncPoll::Succeeded ? written : 0);
            clearActiveWifiOp();
            return;
        }

        case PendingWifiOp::StartAp:
        case PendingWifiOp::None:
            // StartAp completes synchronously in startQueuedWifiOp.
            clearActiveWifiOp();
            return;
    }
}

static void processPendingWifiOp() {
    if (s_activeWifiOp != PendingWifiOp::None) {
        pollActiveWifiOp();
    }
    // Start a newly queued op in the same tick (e.g. a SWITCH:ble revert
    // queueing another rejoin) so we do not wait an extra loop() for the next
    // radio step.
    if (s_activeWifiOp == PendingWifiOp::None) {
        (void)startQueuedWifiOp();
    }
}

// ---------------------------------------------------------------------------
// SoftAP lifetime pump. wifiManager owns the AP's inactivity deadline; this
// owns the SURFACE around it (HTTP, mDNS, active transport, BLE, LED) and the
// two-sided flush window that keeps a teardown from severing its own response.
// ---------------------------------------------------------------------------

// 0 = no teardown armed. Both are read by the deep-sleep guard below.
static uint32_t s_apStopAtMs = 0;
static uint32_t s_apStoppedAtMs = 0;
static const char* s_apStopReason = "";
// True when the armed teardown is completing a `POST /transport {"ble"}`, so
// the surface shutdown lands on BleActive rather than Idle.
static bool s_apStopToBle = false;
// Set by the HTTP handler (loopTask, but from inside WebServer::handleClient —
// see the A7 guard), consumed by processSoftApLifetime().
static volatile bool s_pendingApStop = false;

// Idempotent: a second reason arriving inside the window does not extend it.
static void armSoftApTeardown(const char* reason) {
    if (s_apStopAtMs != 0) {
        return;
    }
    s_apStopReason = reason;
    s_apStopAtMs = millis() + cfg::SOFTAP_TEARDOWN_GRACE_MS;
    if (s_apStopAtMs == 0) {
        s_apStopAtMs = 1;  // 0 is the "not armed" sentinel (once per millis() wrap)
    }
    LOG_INFO(TAG_SYS, "SoftAP teardown armed (%s) — flushing %lu ms", reason,
             static_cast<unsigned long>(cfg::SOFTAP_TEARDOWN_GRACE_MS));
}

// HTTP goes down FIRST: every remaining handler would otherwise run against a
// radio that is already gone. BLE is brought back only if it is actually
// unreachable — under the exclusivity invariant EVERY Wi-Fi bring-up deinits
// NimBLE (finalizeWifiBringUp), so after the AP drops the device would have
// no command surface at all without this. init()/startAdvertising() are both
// idempotent.
static void shutdownSoftApSurface(const char* reason) {
    LOG_INFO(TAG_SYS, "SoftAP surface down (%s, stations=%u)", reason,
             static_cast<unsigned>(wifiManager::softApStationCount()));
    httpServer::stop();
    mdnsManager::stop();
    (void)wifiManager::stopSoftAp();  // logs "SoftAP stopped"
    setActiveTransport(ActiveTransport::Idle, reason);
    if (!bleConnectivity::isCentralConnected() && !bleConnectivity::isAdvertising()) {
        bleConnectivity::init();
        bleConnectivity::startAdvertising();
        LOG_INFO(TAG_SYS, "SoftAP down: BLE advertising restored (low energy fallback)");
    }
    // Restores the advertising blink (same call the BLE-disconnect teardown
    // makes for the same reason).
    rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
    // Unconditional under the exclusivity invariant: BLE was torn down for
    // this whole Wi-Fi session (finalizeWifiBringUp), so no BLE PING could
    // keep lastActivityMs fresh while the AP itself sat idle. Without this
    // reset, millis()-lastActivityMs is already >= SOFTAP_IDLE_TIMEOUT_MS
    // (which is >= IDLE_TIMEOUT_MS by construction) the instant the apBusy
    // guard in loop() lifts, and the device would deep-sleep on the very next
    // tick instead of giving the app an IDLE_TIMEOUT_MS window to reconnect
    // over the BLE advertising just restored above. (The pre-exclusivity
    // "did THIS session tear BLE down?" latch is gone — the answer is now
    // always yes.)
    lastActivityMs = millis();
    s_apStoppedAtMs = millis();
    if (s_apStoppedAtMs == 0) {
        s_apStoppedAtMs = 1;
    }
}

static void processSoftApLifetime() {
    // 1. Reconcile. Belt to beginScan()'s braces: if anything drops the AP radio
    //    behind our back, the surface must follow immediately (no grace — there
    //    is nothing left to flush) or `/status` keeps reporting wifi_ap.
    //    Excluding a pending switch is not an oversight: SWITCH:ble legitimately
    //    drops the AP as its first step and owns the transport transition that
    //    follows (TRANSPORT:ble on LINK_READY). Reconciling there would inject a
    //    spurious TRANSPORT:idle into the middle of a SWITCHING:ble sequence.
    if (s_activeTransport == ActiveTransport::WifiAp && !wifiManager::isSoftApActive() &&
        !transportSwitchPending()) {
        s_apStopAtMs = 0;
        s_apStopToBle = false;
        shutdownSoftApSurface("SoftAP disappeared");
        return;
    }

    // 2. Grace window. loop() keeps calling httpServer::handleClient() while we
    //    wait here, which is exactly what lets an in-flight response flush
    //    before stop() deletes the WebServer and its socket.
    if (s_apStopAtMs != 0) {
        if (!wifiManager::deadlineReached(millis(), s_apStopAtMs)) {
            return;
        }
        s_apStopAtMs = 0;
        const bool toBle = s_apStopToBle;
        s_apStopToBle = false;
        shutdownSoftApSurface(s_apStopReason);
        if (toBle) {
            setActiveTransport(ActiveTransport::BleActive, "AP stop → BLE");
        }
        return;
    }

    // 3. Explicit `POST /transport {"transport":"ble"}` teardown (A7).
    if (s_pendingApStop) {
        s_pendingApStop = false;
        s_apStopToBle = true;
        armSoftApTeardown("POST /transport ble");
        return;
    }

    // 4. A switch in flight owns the radio; do not race its teardown/bring-up.
    if (transportSwitchPending()) {
        return;
    }

    // 5. Inactivity. tickSoftAp() runs unconditionally even in a NO_SLEEP build:
    //    it also drains the AP station connect/disconnect event and emits the
    //    `SoftAP stations=N` line the E2E suite asserts on. Re-arm rather than
    //    ignore Expired, which would leave the deadline permanently in the past.
    if (wifiManager::tickSoftAp() == wifiManager::ApTick::Expired) {
        if (cfg::SLEEP_DISABLED) {
            wifiManager::noteApActivity();
        } else if (wifiManager::softApStationCount() > 0) {
            // A JOINED CLIENT IS PRESENCE. A phone associated to the AP but
            // between HTTP requests (the app backgrounds and its /status poll
            // stops) must not have its network yanked away and the device
            // slept out from under it — a connected device never enters deep
            // sleep on its own (feature.md §2: only the app ends an
            // established connection). Polled only here, at expiry, so the
            // driver query costs nothing per-tick. The AP with ZERO stations
            // still expires exactly as before.
            wifiManager::noteApActivity();
            LOG_INFO(TAG_WIFI, "SoftAP idle deadline deferred — station still associated");
        } else {
            armSoftApTeardown("SoftAP idle timeout");
        }
    }
}

void handleBleCommand(const String& command) {
    rgbLed::flashCommand();  // ~100 ms white flash on any Command write
                             // (esp32_spec.md §4.5.6 / §6). PING never reaches here
                             // — it short-circuits inside BleConnectivity::onWrite,
                             // where it emits its own flashCommand(). One flash per
                             // write in either path; the "exactly once per write"
                             // §6 assertion holds.
    // BleConnectivity::onWrite already invoked the ActivityCallback for this
    // write (every write, PING included), so lastActivityMs, the
    // Idle → BleActive promotion AND the LongPressWindow → PhotoWake
    // promotion (see noteBleActivity) are all done by the time we get here.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse(command);

    switch (cmd.type) {
        case bleCommandParser::CommandType::CONNECT:
            LOG_INFO(TAG_BLE, "CONNECT command: %s", cmd.ssid.c_str());
            // Empty SSID ⇒ malformed: reject BEFORE touching the radio per
            // gatt-profile.yaml lines 43-49 / feature.md §6. Catches
            // `CONNECT:`, `CONNECT::pw` (parser guard leaves ssid empty), and
            // any other malformed payload.
            if (cmd.ssid.length() == 0) {
                bleConnectivity::notifyWifiFailed();
                break;
            }
            if (!queueWifiOp(PendingWifiOp::Connect, cmd.ssid, cmd.password)) {
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::START_AP:
            LOG_INFO(TAG_BLE, "START_AP command");
            if (!queueWifiOp(PendingWifiOp::StartAp)) {
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::HOTSPOT:
            LOG_INFO(TAG_BLE, "HOTSPOT command: %s", cmd.ssid.c_str());
            if (!queueWifiOp(PendingWifiOp::Hotspot, cmd.ssid, cmd.password)) {
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::SCAN_WIFI:
            // Queue for loop(): scan builds a 20-SSID result set and must not
            // nest on the NimBLE host stack (see PendingWifiOp comment).
            if (!queueWifiOp(PendingWifiOp::ScanWifi)) {
                // Still emit the empty-networks sentinel so the app unblocks.
                bleConnectivity::notifyNetworks("");
            }
            break;

        case bleCommandParser::CommandType::STATUS: {
            // Non-mutating snapshot — MUST NOT change currentMode or radio.
            // Reports the active transport including the `ble` kind
            // (activeTransportKind) — `wifiManager::transportKind()` only
            // emits `wifi_*|idle` and never `ble` (esp32_spec §4.1 gap).
            LOG_INFO(TAG_BLE, "STATUS query → TRANSPORT:%s", activeTransportKind());
            bleConnectivity::notifyTransport(activeTransportKind());
            break;
        }

        case bleCommandParser::CommandType::CAPTURE:
            if (s_captureInFlight || s_captureRequested) {
                LOG_WARNING(TAG_CAM, "CAPTURE ignored — capture already in flight");
            } else {
                LOG_INFO(TAG_BLE, "CAPTURE command queued");
                s_captureRequested = true;
            }
            break;

        case bleCommandParser::CommandType::TRANSFER_COMPLETE:
            LOG_INFO(TAG_BLE, "TRANSFER_COMPLETE command, requesting radio shutdown");
            s_shutdownRequest = ShutdownRequest::TransferComplete;
            break;

        case bleCommandParser::CommandType::SLEEP:
            LOG_INFO(TAG_BLE, "SLEEP command, requesting noticed shutdown");
            // `lastActivityMs` was already reset at the top of this callback,
            // satisfying "SLEEP resets the inactivity timer before the
            // sequence runs" (feature.md §2) and eliminating the
            // timer-vs-teardown race.
            s_shutdownRequest = ShutdownRequest::SleepWithNotice;
            break;

        case bleCommandParser::CommandType::SWITCH: {
            // feature.md §2.1.1 / §2.3: SWITCH:<kind> switches the active
            // transport; kind ∈ ble|wifi. Order of rejections:
            //   1. unknown kind → SWITCH_FAILED:<kind> (no state change)
            //   2. no-op (target == active) → ack TRANSPORT:<active>
            //   3. in-flight work (capture OR upload busy) → SWITCH_FAILED:<kind>
            //      without aborting the op (feature.md §2.3.1 Lock/Busy, §5 #8)
            //   4. re-entrant (switch already pending) → SWITCH_FAILED:<kind>
            //      without aborting the in-flight switch (§2.3.1, §5 #7)
            // Then queue the switch and emit SWITCHING:<kind>.
            const String& kind = cmd.value;
            if (kind == "ble") {
                // §5 commit #6: SWITCH:ble bounded LINK_READY wait. If BLE is
                // already the active transport, this is the §2.3 step-2 no-op.
                if (s_activeTransport == ActiveTransport::BleActive) {
                    bleConnectivity::notifyTransport("ble");
                    break;
                }
                // In-flight work — reject (Lock/Busy) without aborting the op.
                if (transportCaptureOrUploadInFlight()) {
                    bleConnectivity::notifySwitchFailed("ble");
                    break;
                }
                // Re-entrancy: another switch already pending — reject without
                // aborting the in-flight switch (feature.md §2.3.1). HTTP path
                // surfaces this as 409 {"error":"SWITCH_IN_PROGRESS"} (§5 #12).
                if (transportSwitchPending()) {
                    bleConnectivity::notifySwitchFailed("ble");
                    break;
                }
                // Tear-down + re-advertise + bounded LINK_READY wait happens
                // in processPendingSwitch() (no WiFi ops from the NimBLE host
                // task). emit SWITCHING:ble and set the pending state.
                bleConnectivity::notifySwitching("ble");
                s_switchOriginMode = wifiManager::getMode();  // revert target on timeout
                s_pendingSwitch = PendingSwitch::BleWaiting;
                s_switchBleWaitStartMs = 0;  // processPendingSwitch arms it.
                break;
            }
            if (kind != "wifi") {
                bleConnectivity::notifySwitchFailed(kind);
                break;
            }
            // No-op: switching to the already-active transport acks with
            // TRANSPORT:<old_kind> directly (feature.md §2.3 step 2).
            if (isWifiTransport(s_activeTransport)) {
                bleConnectivity::notifyTransport(activeTransportKind());
                break;
            }
            // In-flight work — reject (Lock/Busy) without aborting the op.
            if (transportCaptureOrUploadInFlight()) {
                bleConnectivity::notifySwitchFailed("wifi");
                break;
            }
            // Re-entrancy: another switch already pending — reject this request
            // without aborting the in-flight switch. queueWifiOp would also
            // refuse a second wifi bring-up; this guard is the contract-level
            // re-entrancy rejection that also covers the wifi→ble race.
            if (transportSwitchPending()) {
                bleConnectivity::notifySwitchFailed("wifi");
                break;
            }
            // SWITCH:wifi cannot be honoured any more: it used to mean "rejoin
            // the stored network", and nothing is stored. Refuse it outright
            // rather than emitting SWITCHING: and failing a tick later — the
            // contract's unknown-<kind> branch already establishes
            // SWITCH_FAILED with no preceding SWITCHING and no state change.
            // Wi-Fi is reached with CONNECT:<ssid>:<password> instead, which the
            // app sends after a SCAN_WIFI.
            LOG_INFO(TAG_BLE, "SWITCH:wifi refused — Wi-Fi needs credentials, send CONNECT:");
            bleConnectivity::notifySwitchFailed("wifi");
            break;
        }

        default:
            LOG_WARNING(TAG_BLE, "Unknown command type");
            break;
    }
}

// `POST /transport` backend — HTTP parity for the BLE SWITCH:<kind> opcode
// (contracts/http/openapi.yaml `/transport`, feature.md §2.3.1 / §5 #12).
// Runs on loopTask via WebServer::handleClient, so it may queue Wi-Fi work
// directly. The rejection ORDER mirrors the BLE SWITCH arm exactly — unknown
// kind, then no-op, then in-flight work, then re-entrancy — so the two
// transports cannot disagree about what a given request means.
//
// This is the only way back to BLE once a SWITCH:wifi has torn the radio down:
// at that point the BLE command surface is gone by design and HTTP is the sole
// remaining channel.
static httpServer::TransportSwitchOutcome handleTransportSwitchRequest(const String& kind) {
    if (kind != "ble" && kind != "wifi") {
        return httpServer::TransportSwitchOutcome::UnknownKind;
    }
    const bool wantBle = (kind == "ble");

    // 2. No-op — target is already the active transport.
    if (wantBle ? (s_activeTransport == ActiveTransport::BleActive)
                : isWifiTransport(s_activeTransport)) {
        return httpServer::TransportSwitchOutcome::AlreadyActive;
    }
    // 3. In-flight work — reject without aborting the op.
    if (s_captureInFlight) {
        return httpServer::TransportSwitchOutcome::CaptureInProgress;
    }
    if (httpServer::isUploading()) {
        return httpServer::TransportSwitchOutcome::UploadInProgress;
    }
    // 4. Re-entrancy — a switch is already in flight.
    if (transportSwitchPending()) {
        return httpServer::TransportSwitchOutcome::SwitchInProgress;
    }

    if (wantBle) {
        // AP up with no central attached — the case A4 created. The normal
        // SWITCH:ble path is actively harmful here: it waits
        // BLE_SWITCH_WAIT_LINK_READY_MS (30 s) for a LINK_READY that no central
        // can emit, then reverts by raising a brand-new SoftAP — i.e. right
        // back where it started, half a minute later. With a live central the
        // existing path is correct (linkReadyEmitted is already true from the
        // original CCCD subscribe, so it completes on the next tick).
        if (wifiManager::isSoftApActive() && !bleConnectivity::isCentralConnected()) {
            s_pendingApStop = true;  // consumed in loop() behind the grace window:
                                     // stopping HTTP from inside a handler deletes the
                                     // WebServer (and socket) we are responding on
            return httpServer::TransportSwitchOutcome::Switching;
        }
        bleConnectivity::notifySwitching("ble");
        s_switchOriginMode = wifiManager::getMode();  // revert target on timeout
        s_pendingSwitch = PendingSwitch::BleWaiting;
        s_switchBleWaitStartMs = 0;  // processPendingSwitch arms it
        return httpServer::TransportSwitchOutcome::Switching;
    }
    // Same as the BLE arm above: there is no stored network to return to, and
    // this surface has no way to carry credentials. Fail the request outright.
    LOG_INFO(TAG_SYS, "POST /transport wifi refused — Wi-Fi needs credentials, send CONNECT:");
    return httpServer::TransportSwitchOutcome::Failed;
}

// Bring the NimBLE stack up and wire its callbacks (setup path).
static void startBleStack() {
    bleConnectivity::init();
    bleConnectivity::setCommandCallback(handleBleCommand);
    bleConnectivity::setActivityCallback(noteBleActivity);
    bleConnectivity::setDisconnectCallback(noteBleCentralDisconnected);
}

void initLogger() {
    Serial.begin(115200);
    unsigned long start = millis();
    while (!Serial && (millis() - start) < 2000) {
        delay(10);
    }

#if LOG_ENABLE_FILE
    logger::init();
#endif

    LOG_INFO(TAG_SYS, "Logger initialized");
}

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Classify the press that woke us from deep sleep. MUST run before any other
// init — see the call site at the top of setup(). Two hazards this guards
// against, both of which silently disabled photo capture:
//
//  1. The pad is still muxed to the RTC IO peripheral on wake. EXT1 arming
//     (ext1_wakeup_prepare) calls rtc_gpio_init() on the button GPIO, and we
//     keep ESP_PD_DOMAIN_RTC_PERIPH powered in configureExt1Wakeup() so that
//     mux survives the sleep. While a pad is RTC-muxed its digital input path
//     is disconnected and digitalRead() returns a constant LOW, which reads as
//     an infinite hold — every wake would classify as Long and skip capture.
//     Hand the pad back to the GPIO matrix before the first digitalRead().
//  2. The button may already be released when we look. A short press lasts a
//     few hundred ms; anything that runs after Serial/BLE/Wi-Fi/camera init is
//     far too late to observe it. Released == Short by definition (a long
//     press would still be held), and returning early is also what keeps us
//     out of an endless poll loop: poll() never leaves Idle once begin(false)
//     has left the state machine there.
// NOLINTNEXTLINE(modernize-use-trailing-return-type)
buttonPress::PressPhase classifyWakePress() {
    rtc_gpio_deinit(BUTTON_GPIO);
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);

    if (digitalRead(static_cast<int>(BUTTON_GPIO)) != LOW) {
        return buttonPress::PressPhase::Short;
    }

    buttonPress::begin(/*held=*/true);
    buttonPress::PressPhase phase = buttonPress::PressPhase::Idle;
    while (phase == buttonPress::PressPhase::Idle) {
        delay(cfg::BUTTON_DEBOUNCE_MS);
        phase = buttonPress::poll(digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW);
    }
    buttonPress::reset();
    return phase;
}
#endif

// Block until the shutter button is released (sustained HIGH). Without this we
// re-arm EXT1 (ANY_LOW) and call esp_deep_sleep_start() while the button is
// still pressed, so it wakes again immediately — capturing photos in a loop for
// as long as the button is held.
// cppcheck-suppress unusedFunction
void waitForButtonRelease() {
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);
    constexpr int RELEASE_STABLE_MS = 50;  // debounce: require a steady release
    int stableMs = 0;
    while (stableMs < RELEASE_STABLE_MS) {
        stableMs = (digitalRead(static_cast<int>(BUTTON_GPIO)) == HIGH) ? stableMs + 10 : 0;
        delay(10);
    }
    LOG_INFO(TAG_SYS, "Button released");
}

// cppcheck-suppress unusedFunction
void configureExt1Wakeup() {
    rtc_gpio_pullup_en(BUTTON_GPIO);
    rtc_gpio_pulldown_dis(BUTTON_GPIO);
    // Keep the RTC peripherals powered through deep sleep so the internal
    // pull-up above stays active; otherwise the button GPIO can float low and
    // re-trigger ANY_LOW the instant we sleep. Costs a little sleep current.
    esp_sleep_pd_config(ESP_PD_DOMAIN_RTC_PERIPH, ESP_PD_OPTION_ON);
    esp_sleep_enable_ext1_wakeup(deepsleep::BUTTON_PIN_BITMASK, ESP_EXT1_WAKEUP_ANY_LOW);
    LOG_INFO(TAG_SYS, "EXT1 wakeup configured on GPIO %u", cfg::ButtonPins::BUTTON);
}

// Re-aim the task watchdog for connectivity mode instead of switching it off.
//
// The problem it was originally added for is real: the TWDT watches IDLE0 by
// default, and with loopTask pinned to Core 0 a busy loop starves IDLE0 and
// panics on the *idle* task — a false positive that says nothing useful. But
// disabling the TWDT outright removes the only recovery the device has, and
// this firmware has several genuinely blocking waits (the SD bus lock, the
// Core-1 capture rendezvous, the logger flush). With the watchdog gone, one
// wedged SD op leaves the device awake and unreachable, draining the battery,
// until someone power-cycles it — strictly worse than a panic-reboot into a
// clean boot.
//
// So: drop the idle-task subscriptions (kills the false positive), keep the
// TWDT armed, and subscribe loopTask — the task whose wedging actually
// matters. loop() feeds it every iteration; the shutdown path unsubscribes
// before deep sleep. `esp_task_wdt_init` on an already-initialised TWDT
// updates the timeout in place, which is how the 5 s sdkconfig default is
// widened to the connectivity-loop budget.
// cppcheck-suppress unusedFunction
void configureWatchdogForConnectivity() {
#if !CONFIG_FREERTOS_UNICORE
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandleForCPU(0));
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandleForCPU(1));
#else
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandle());
#endif

    const esp_err_t initErr = esp_task_wdt_init(cfg::LOOP_TASK_WDT_TIMEOUT_S, /*panic=*/true);
    if (initErr != ESP_OK) {
        LOG_WARNING(TAG_SYS, "Watchdog reconfigure failed (%d)", static_cast<int>(initErr));
        return;
    }
    const esp_err_t addErr = esp_task_wdt_add(nullptr);  // loopTask
    if (addErr != ESP_OK) {
        LOG_WARNING(TAG_SYS, "Watchdog could not subscribe loopTask (%d)",
                    static_cast<int>(addErr));
        return;
    }
    LOG_INFO(TAG_SYS, "Watchdog armed on loopTask (%lu s, idle tasks unsubscribed)",
             static_cast<unsigned long>(cfg::LOOP_TASK_WDT_TIMEOUT_S));
}

// Release the watchdog before a teardown that legitimately blocks past the
// budget and ends in deep sleep (from which there is nothing to recover).
// cppcheck-suppress unusedFunction
void releaseWatchdogForShutdown() {
    (void)esp_task_wdt_delete(nullptr);
    (void)esp_task_wdt_deinit();
}

// Reserve -> capture -> store -> commit. Returns true and sets `outId` only
// when the JPEG is durably on the card. Runs on the Core-1 photo_capture task.
// The SD mutex is taken only around actual SD_MMC work (each storage:: helper
// locks internally; the exists/reconcile block below locks here) — holding it
// across camera::capture() or the NVS commit would stall Core-0 HTTP/logger
// for the whole frame-grab duration for no reason.
static bool capturePhotoToStorage(uint32_t& outId) {
    if (!storage::ensureMounted()) {
        LOG_ERROR(TAG_STRG, "SD init failed");
        return false;
    }

#if LOG_ENABLE_FILE
    if (!s_loggerFileStarted) {
        logger::start();
        s_loggerFileStarted = true;
    }
#endif

    uint32_t id = 0;
    if (!photoStore::reserveId(id)) {
        return false;
    }

    std::array<char, cfg::FILENAME_BUF_SIZE> filename{};
    deepsleep::generateFilename(filename.data(), filename.size(), static_cast<int32_t>(id));

    {
        storage::SdLock sdGuard;
        if (!sdGuard.held()) {
            LOG_ERROR(TAG_CAM, "SD bus busy — capture refused");
            return false;
        }
        if (SD_MMC.exists(filename.data())) {
            LOG_WARNING(TAG_CAM, "Photo id %u collides with an existing file — reconciling",
                        static_cast<unsigned int>(id));
            (void)photoStore::reconcileWithStorage();
            if (!photoStore::reserveId(id)) {
                return false;
            }
            deepsleep::generateFilename(filename.data(), filename.size(), static_cast<int32_t>(id));
            if (SD_MMC.exists(filename.data())) {
                LOG_ERROR(TAG_CAM, "Photo id %u still collides after reconcile",
                          static_cast<unsigned int>(id));
                return false;
            }
        }
    }

    camera::CaptureResult result = camera::capture();
    if (!result.valid) {
        LOG_ERROR(TAG_CAM, "Capture failed");
        return false;
    }

    const bool success = storage::saveFile(filename.data(), result.data, result.length);
    camera::release();
    if (!success) {
        LOG_ERROR(TAG_CAM, "Photo save failed");
        return false;
    }

    if (!photoStore::commitId(id)) {
        LOG_ERROR(TAG_CAM, "Photo id commit failed after durable write");
        return false;
    }

    outId = id;
    LOG_INFO(TAG_CAM, "[SAVED] %s (%zu bytes)", filename.data(), result.length);
    return true;
}

// The single entry point on the photo_capture task: performs the attempt and
// emits EXACTLY ONE Status notification, and only when a central is subscribed.
//
// The subscribed check and the notify go through ONE call
// (bleConnectivity::notifyPhotoResult) deliberately. This runs on Core 1 while
// Core 0 can be tearing the BLE stack down, and a separate
// isCentralConnected()/isStatusSubscribed() pair followed by notifyPhoto()
// leaves a window in which the characteristics are freed between the check and
// the use — a cross-core use-after-free on the GATT server.
static void runCaptureAttempt() {
    uint32_t id = 0;
    const bool ok = capturePhotoToStorage(id);
    // Published for the `POST /capture` waiter (handleHttpCaptureRequest) BEFORE
    // photoCaptureTask gives the done semaphore, so the waiter that the give
    // releases is guaranteed to read THIS attempt's result. Written on Core 1,
    // read on Core 0 — hence volatile.
    s_lastCaptureId = ok ? id : 0;
    s_lastCaptureOk = ok;
    bleConnectivity::notifyPhotoResult(ok, id);
}

// Core-1 photo worker. Blocks on a task notification; each notify runs one
// capture attempt. Ordering matters: the done semaphore is given BEFORE
// s_captureInFlight clears, so a new requester that observes inFlight==false
// is guaranteed the previous give already happened — its drain-then-wait in
// requestCapture() cannot consume a stale give and return early.
// s_captureDoneSem is never null here: startPhotoCaptureTask() creates it
// before the task, and bails out without a task if the alloc fails.
static void photoCaptureTask(void* /*param*/) {
    LOG_INFO(TAG_CAM, "photo_capture task running on core %d", static_cast<int>(xPortGetCoreID()));
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        runCaptureAttempt();
        xSemaphoreGive(s_captureDoneSem);
        s_captureInFlight = false;
    }
}

// Post one capture to the Core-1 task. When waitForDone is true, block until
// the attempt finishes (wake-path / Wokwi ordering). Returns false if the
// task is missing or a capture is already in flight / queued.
static bool requestCapture(bool waitForDone) {
    if (s_captureTaskHandle == nullptr) {
        LOG_ERROR(TAG_CAM, "photo_capture task not started");
        return false;
    }
    // USB MSC owns the SD card: refuse rather than let the attempt run and fail
    // deep in storage::saveFile(). feature.md §2 requires a refusal, not a
    // silent drop, so this is a WARNING the caller reports back as a failure.
    if (s_captureBlocked) {
        LOG_WARNING(TAG_CAM, "CAPTURE refused — SD card is shared with a USB host");
        return false;
    }
    if (s_captureInFlight) {
        LOG_WARNING(TAG_CAM, "CAPTURE ignored — capture already in flight");
        return false;
    }
    // Claim before notify so a concurrent BLE CAPTURE / button press sees busy.
    s_captureInFlight = true;
    // Drain the previous attempt's give (safe: inFlight==false above means the
    // worker already gave it) so the wait below is for *this* attempt.
    (void)xSemaphoreTake(s_captureDoneSem, 0);
    xTaskNotifyGive(s_captureTaskHandle);
    if (waitForDone) {
        // Bounded: a wedged SD/camera op on Core 1 must not park loopTask
        // forever with no watchdog left to break the deadlock.
        //
        // CHUNKED, not one 20 s take: this wait is now reachable from a `POST
        // /capture` handler inside loop(), and a single take that long consumes
        // two thirds of LOOP_TASK_WDT_TIMEOUT_S (30 s) without feeding the
        // watchdog — leaving 10 s for everything else in the tick and a real
        // risk of a panic-reboot on a merely slow capture. Same take-a-slice /
        // esp_task_wdt_reset() pattern as waitForCaptureIdle().
        constexpr uint32_t WAIT_SLICE_MS = 500;
        const uint32_t start = millis();
        bool done = false;
        while ((millis() - start) < cfg::CAPTURE_WAIT_TIMEOUT_MS) {
            if (xSemaphoreTake(s_captureDoneSem, pdMS_TO_TICKS(WAIT_SLICE_MS)) == pdTRUE) {
                done = true;
                break;
            }
            (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        }
        if (!done) {
            LOG_WARNING(TAG_CAM, "Capture did not finish within %lu ms — continuing",
                        static_cast<unsigned long>(cfg::CAPTURE_WAIT_TIMEOUT_MS));
        }
    }
    return true;
}

// `POST /capture` backend — HTTP parity for the BLE CAPTURE opcode. Runs on
// loopTask via WebServer::handleClient, so it may block on the Core-1
// rendezvous (bounded + watchdog-fed inside requestCapture).
/**
 * Backend for `POST /sleep` — HTTP parity for the BLE `SLEEP` opcode, which is
 * what lets a phone on Wi-Fi put the device to sleep without first walking it
 * back to BLE.
 *
 * Records the request and returns; `loop()` runs the sequence on its next tick
 * (see the ShutdownRequest note at the top of this file). Doing it inline would
 * free the BLE/Wi-Fi stacks from inside the HTTP callback that is still holding
 * the client socket, and `esp_deep_sleep_start()` never returns, so the 200
 * would never reach the wire.
 *
 * The one refusal: a USB host holding the SD volume. Cutting power with a dirty
 * FAT cache mounted is the corruption path this firmware can actually control,
 * and an explicit request does not make it safe — the idle path declines for the
 * same reason (see the mscBusy gate in loop()). Note the BLE `SLEEP` opcode does
 * NOT make this check; widening it is out of scope here, and USB_MSC=1 is not a
 * default build.
 *
 * Nothing else is refused. In particular a live SoftAP does NOT block this: the
 * idle-sleep suppression exists so a phone pulling photos is not cut off
 * mid-transfer, but this request arrives over that very AP and is the user
 * asking for exactly this. The deferred-shutdown switch in loop() runs before
 * that gate, so the bypass is structural rather than a special case here.
 */
static httpServer::SleepOutcome handleHttpSleepRequest() {
    if (usbMsc::isMscActive()) {
        LOG_WARNING(TAG_HTTP, "POST /sleep refused: USB host holds the SD volume");
        return httpServer::SleepOutcome::Refused;
    }
    LOG_INFO(TAG_HTTP, "POST /sleep accepted, requesting noticed shutdown");
    s_shutdownRequest = ShutdownRequest::SleepWithNotice;
    return httpServer::SleepOutcome::Accepted;
}

static httpServer::CaptureOutcome handleHttpCaptureRequest(uint32_t& outId) {
    // s_captureRequested covers a BLE CAPTURE queued this tick but not yet
    // posted — handleClient() runs before processPendingCapture() in loop().
    if (s_captureInFlight || s_captureRequested) {
        return httpServer::CaptureOutcome::InFlight;
    }
    // Cleared before the request so a timed-out wait below cannot report the
    // PREVIOUS attempt's id as this request's result.
    s_lastCaptureOk = false;
    s_lastCaptureId = 0;
    if (!requestCapture(/*waitForDone=*/true)) {
        return httpServer::CaptureOutcome::Failed;
    }
    if (!s_lastCaptureOk) {
        return httpServer::CaptureOutcome::Failed;
    }
    outId = s_lastCaptureId;
    return httpServer::CaptureOutcome::Ok;
}

// Bounded wait for an in-flight Core-1 capture before deep sleep, so power is
// never yanked mid SD write (torn photo file / FAT corruption).
static void waitForCaptureIdle() {
    if (!s_captureInFlight) {
        return;
    }
    LOG_INFO(TAG_SYS, "Waiting for in-flight capture before sleep");
    constexpr uint32_t MAX_WAIT_MS = 15000;
    const uint32_t start = millis();
    while (s_captureInFlight && (millis() - start) < MAX_WAIT_MS) {
        (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        delay(10);
    }
    if (s_captureInFlight) {
        LOG_WARNING(TAG_SYS, "Capture still in flight after %lu ms — sleeping anyway",
                    static_cast<unsigned long>(MAX_WAIT_MS));
    }
}

// Camera gate for USB MSC, injected into usbMsc as function pointers (src/ is
// not compiled into `pio test`, so the module cannot `extern` these).
//
// pause: block new captures, then wait out any in-flight one. Returning before
// the Core-1 write finishes would hand a half-written photo to the host — the
// torn-file case feature.md §2 forbids. Same bounded, watchdog-fed shape as
// waitForCaptureIdle(); this runs on loopTask, which stays TWDT-subscribed here
// (unlike the sleep path, which has already released the watchdog).
static void pauseCameraForMsc() {
    s_captureBlocked = true;
    if (!s_captureInFlight) {
        return;
    }
    LOG_INFO(TAG_SYS, "Waiting for in-flight capture before sharing SD over USB");
    const uint32_t start = millis();
    while (s_captureInFlight && (millis() - start) < cfg::USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS) {
        (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        delay(10);
    }
    if (s_captureInFlight) {
        LOG_WARNING(TAG_SYS, "Capture still in flight after %lu ms — sharing anyway",
                    static_cast<unsigned long>(cfg::USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS));
    }
}

static void resumeCameraAfterMsc() { s_captureBlocked = false; }

static void processPendingCapture() {
    if (!s_captureRequested) {
        return;
    }
    s_captureRequested = false;
    (void)requestCapture(/*waitForDone=*/false);
}

void capturePhoto() { (void)requestCapture(/*waitForDone=*/true); }

static void startPhotoCaptureTask() {
    s_captureDoneSem = xSemaphoreCreateBinary();
    if (s_captureDoneSem == nullptr) {
        LOG_ERROR(TAG_CAM, "photo_capture done semaphore alloc failed");
        return;
    }
    const BaseType_t ok =
        xTaskCreatePinnedToCore(photoCaptureTask, "photo_capture", cfg::PHOTO_CAPTURE_TASK_STACK,
                                nullptr, static_cast<UBaseType_t>(cfg::PHOTO_CAPTURE_TASK_PRIORITY),
                                &s_captureTaskHandle, cfg::PHOTO_CAPTURE_TASK_CORE);
    if (ok != pdPASS) {
        s_captureTaskHandle = nullptr;
        LOG_ERROR(TAG_CAM, "photo_capture task alloc failed");
    }
}

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION
void simulateDeepSleep() {
    rgbLed::fadeToSleep();  // sim shows the magenta fade too (esp32_spec.md §4.5.11)
    LOG_INFO(TAG_SYS, "Entering deep sleep");
#if LOG_ENABLE_FILE
    logger::shutdown();
#endif
    Serial.flush();
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);
    while (digitalRead(static_cast<int>(BUTTON_GPIO)) == HIGH) {
        delay(10);
    }
}
#else
void enterDeepSleep() {
    // Arm the wake source HERE, not at the call sites: EXT1 config lives in
    // ordinary RAM and is wiped by every deep-sleep reset, so a sleep entered
    // without re-arming leaves the device button-dead until a power cycle.
    // Folding the arm into the one function that actually sleeps makes that
    // mistake impossible to reintroduce.
    configureExt1Wakeup();
    LOG_INFO(TAG_SYS, "Entering deep sleep");
#if LOG_ENABLE_FILE
    logger::shutdown();
#endif
    Serial.flush();
    esp_deep_sleep_start();
}
#endif

// cppcheck-suppress unusedFunction
void setup() {
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    // Deliberately ahead of initLogger(): the button is released long before
    // Serial/BLE/Wi-Fi/camera init finishes, so classification has to happen
    // first and the outcome is logged further down. Costs nothing on a cold
    // boot and at most BUTTON_LONG_PRESS_MS on a held press.
    const esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
    const bool ext1Wake = (cause == ESP_SLEEP_WAKEUP_EXT1);
    const buttonPress::PressPhase wakePhase =
        ext1Wake ? classifyWakePress() : buttonPress::PressPhase::Idle;
    if (wakePhase == buttonPress::PressPhase::Long) {
        // Anchor the advertising window on the threshold-crossing instant,
        // which is *now* — classifyWakePress() returns the moment the 3 s
        // threshold is crossed, while the button is still held. Subtracting
        // the threshold means a 5 s hold still yields a full 120 s window.
        s_modeStartMs = millis() - cfg::BUTTON_LONG_PRESS_MS;
    }
#endif

    // RGB status LED: init + brief blocking white boot flash BEFORE
    // initLogger() (esp32_spec.md §4.5.1) so the LED satisfies the AC "no
    // other init output required from the LED". The "rgb: boot flash" /
    // "rgb: init ok" log lines emitted inside RgbLed run before Serial is
    // open, so logger::log() early-returns (Logger.cpp:78) and they are
    // silently dropped on real hardware; the later "rgb: self-test verdict"
    // line is logged after initLogger() and is captured. Behavior of the
    // LED (the actual white flash) is unaffected.
    rgbLed::init();
    rgbLed::set(rgbLed::State::BootFlash);  // blocking 150 ms white flash

    initLogger();
    // SD mutex must exist before the Core-1 capture task can contend for it.
    storage::initSdLock();
    // Serialise logger SD flush against Core-1 capture / HTTP (Logger stays
    // Storage-agnostic via function-pointer hooks).
    logger::setSdLockHooks(storage::lockSd, storage::unlockSd);
    LOG_INFO(TAG_SYS, "Arduino loopTask on core %d (WiFi/BLE affinity)",
             static_cast<int>(xPortGetCoreID()));

    // Before the Core-1 task exists, so the gate is wired the first time
    // usbMsc::update() can possibly take the card. No-op unless USB_MSC=1.
    usbMsc::setCameraGateCallbacks(pauseCameraForMsc, resumeCameraAfterMsc);
    (void)usbMsc::begin();

    startPhotoCaptureTask();

    startBleStack();
    httpServer::setActivityCallback(noteHttpActivity);
    // Injected, not `extern`-linked: src/ is not compiled into `pio test`, so
    // an extern reference from the HttpServer library would break every
    // unit-test env that links it.
    httpServer::setTransportKindProvider(activeTransportKind);
    httpServer::setTransportSwitchHandler(handleTransportSwitchRequest);
    httpServer::setCaptureHandler(handleHttpCaptureRequest);
    httpServer::setSleepHandler(handleHttpSleepRequest);

    // Advertise so the app can connect over BLE — the one boot-time surface,
    // raised UNCONDITIONALLY on every wake (cold boot, long press, short
    // press). The device must always come up connectable: whatever woke it,
    // Bluetooth is how the app reaches it.
    bleConnectivity::startAdvertising();
    rgbLed::onBleAdvertisingStart();  // LED → advertising blink (esp32_spec.md §4.5.3)

    // THERE IS NO BOOT WI-FI POLICY, DELIBERATELY. Do not restore one.
    //
    // The device always starts on Bluetooth, whatever woke it. Every Wi-Fi entry
    // point is a request that arrives over that link — CONNECT:, START_AP,
    // HOTSPOT: — and none of them can be anticipated at boot:
    //  - it cannot rejoin, because credentials are never stored (see
    //    WifiManager: nothing about a connection survives a power cycle, so that
    //    every session exercises a real establishment);
    //  - it cannot scan, because scanning is on-request only (SCAN_WIFI);
    //  - and a successful bring-up here would tear BLE down seconds later under
    //    the exclusivity invariant (finalizeWifiBringUp) — leaving a device that
    //    has just powered on unreachable by the app that is looking for it.
    //
    // The `provisioning_strategy` preference is gone with the stored
    // credentials — with no remembered network there is nothing for a strategy
    // to choose between. This supersedes smart-wifi-provisioning's boot
    // rejoin/scan rules.

#if defined(RGB_LED_FORCE_SELFTEST_FAIL)
    const bool camOk = false;  // test seam: force self-test failure (§4.5.2 / §6)
#else
    const bool camOk = camera::init();
#endif
    if (camOk) {
        LOG_INFO(TAG_RGB, "rgb: self-test verdict (ok=%d)", 1);
        LOG_INFO(TAG_SYS, "Camera profile: %s", camera::profileName());
        // Advertising LED state was already set by the onBleAdvertisingStart()
        // hook above (esp32_spec.md §4.5.3); nothing more to do on success.
    } else {
        LOG_INFO(TAG_RGB, "rgb: self-test verdict (ok=%d)", 0);
        rgbLed::set(rgbLed::State::SelfTestFail);  // blocking red x3
        LOG_ERROR(TAG_CAM, "Camera initialization failed");
        // feature.md §4.6: halt is owned by main.cpp, not RgbLed.
        while (true) {
            delay(100);
        }
    }

    // Pump the non-blocking advertising blink once so the §6
    // "rgb: BLE advertising blink" log line is emitted before the Wokwi
    // diverged loop's first simulateDeepSleep() (which has no loop()). On the
    // non-Wokwi path loop() continues pumping tick() each iteration.
    rgbLed::tick();

    operationalBootCount++;

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION
    // NOTE: long-press advertising window is gated off in Wokwi simulation for
    // Phase 1. The diverged loop below still serves single-press capture tests
    // (the simulation covers deep-sleep wake + capturePhoto only).
    LOG_INFO(TAG_SYS, "[BOOT] cold boot, count=%ld", static_cast<long>(operationalBootCount));

    while (true) {
        simulateDeepSleep();  // rgbLed::fadeToSleep() runs at its top (§4.5.11)
        operationalBootCount++;
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        capturePhoto();  // → runCaptureAttempt(); sim has no subscribed central
        // The sim has no real central, so isStatusSubscribed() is false and the sim
        // behaves exactly as today apart from the id source.
        rgbLed::onBleAdvertisingStart();
        rgbLed::tick();
    }
#else
    // `cause` / `wakePhase` were resolved at the top of setup(); acting on the
    // classification is deferred to here so capturePhoto() runs after
    // camera::init() and the logs land after initLogger().
    if (ext1Wake) {
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        if (wakePhase == buttonPress::PressPhase::Long) {
            s_connectivityMode = ConnectivityMode::LongPressWindow;
            LOG_INFO(TAG_SYS,
                     "Long-press wake: BLE advertising window active "
                     "(%lu ms budget)",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            // Skip photo capture on long-press.
        } else {
            // One press = one photo, then the device stays up in connectivity
            // mode like any other wake: BLE already advertising (above), idle
            // timeout in loop() decides when it goes back down. The earlier
            // photo-only variant slept right here — without re-arming EXT1,
            // which left the button dead until a power cycle — and it also
            // meant a press never gave the app a device to connect to.
            s_connectivityMode = ConnectivityMode::PhotoWake;
            (void)requestCapture(/*waitForDone=*/true);
        }
    } else {
        LOG_INFO(TAG_SYS, "[BOOT] cold boot, count=%ld", static_cast<long>(operationalBootCount));
        s_connectivityMode = ConnectivityMode::ColdBoot;
    }

    // Mandatory on both paths: without this we re-arm EXT1 (ANY_LOW) and call
    // esp_deep_sleep_start() while the button is still pressed, waking again
    // immediately and looping forever.
    waitForButtonRelease();

    // Stay awake to serve BLE provisioning + HTTP; loop() pumps the HTTP server
    // and deep-sleeps on TRANSFER_COMPLETE or after IDLE_TIMEOUT_MS of
    // inactivity. The watchdog is re-aimed at loopTask (see the function) so a
    // wedged loop still reboots the device instead of stranding it awake.
    configureWatchdogForConnectivity();
    lastActivityMs = millis();
    LOG_INFO(TAG_SYS, "Connectivity mode active (idle timeout %lu ms)",
             static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
    if (cfg::SLEEP_DISABLED) {
        // Serial is the only place an operator will notice which firmware is
        // on the board — announce a debug build every boot.
        LOG_WARNING(TAG_SYS,
                    "NO_SLEEP build: idle timeout, BLE advertising window and "
                    "SoftAP idle timeout DISABLED (SLEEP command still sleeps)");
    }
#endif
}

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Shared long-press action, also reachable from the serial bench escape
// below: open/renew the BLE advertising window, or — when a Wi-Fi transport
// is active — force Low energy through the same internal path as
// `POST /transport {"ble"}` (exclusivity invariant: a bare
// startAdvertising() would no-op against a deinit'd stack and leave a mixed
// state). Safe from loopTask only — the same context the HTTP handler calls
// it from; the NimBLE host task must not queue Wi-Fi work directly.
static void openBleWindowOrForceLow(const char* origin) {
    if (isWifiTransport(s_activeTransport)) {
        LOG_INFO(TAG_SYS, "%s: forcing Low energy (BLE) from %s", origin, activeTransportKind());
        const httpServer::TransportSwitchOutcome outcome = handleTransportSwitchRequest("ble");
        if (outcome != httpServer::TransportSwitchOutcome::Switching) {
            // Busy (capture/upload/switch in flight) — rejected without
            // aborting the in-flight work, same contract as HTTP/BLE.
            LOG_WARNING(TAG_SYS, "%s: switch to BLE rejected (outcome=%d)", origin,
                        static_cast<int>(outcome));
        }
    } else {
        // Same intent as the long-press boot-policy skip in setup(): the user
        // (button or bench serial) explicitly asked for BLE, so cancel any
        // queued/in-flight boot Wi-Fi work — letting a boot rejoin finish
        // would tear BLE down seconds later (finalizeWifiBringUp) and defeat
        // the escape hatch. Mirrors the PendingSwitch::BleWaiting entry
        // sequence (minus the HTTP/mDNS stop — no Wi-Fi transport is up yet).
        if (s_pendingWifiOp != PendingWifiOp::None || s_activeWifiOp != PendingWifiOp::None) {
            LOG_INFO(TAG_SYS, "%s: cancelling queued boot Wi-Fi work (BLE requested)", origin);
            cancelPendingWifiWork();
        }
        if (bleConnectivity::isAdvertising()) {
            LOG_INFO(TAG_BLE, "%s: BLE already advertising, nothing to do", origin);
        } else {
            LOG_INFO(TAG_BLE, "%s: starting BLE advertising", origin);
            bleConnectivity::startAdvertising();
            rgbLed::onBleAdvertisingStart();  // LED → advertising blink (§4.5.3)
        }
    }
    // Re-anchor the window so the user gets a full budget from this press.
    // Only meaningful in LongPressWindow mode; the ColdBoot / PhotoWake
    // idle timeout is longer and must not be shortened by a long press.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        s_modeStartMs = millis();
    }
}

// Bench escape: a `BLE_WINDOW` line on the USB serial acts exactly like a
// physical long press. Host-driven e2e (bleak / tests.sh) needs the device
// advertising without an operator: a DTR/RTS toggle resets even a
// deep-sleeping board into cold boot (which stays awake for IDLE_TIMEOUT_MS
// but never advertises on its own), and this token then opens the window.
// Line-oriented, bounded buffer, unknown lines discarded silently — the
// port also carries humans typing and log followers.
static void handleSerialBenchWake() {
    static char buf[16];
    static size_t len = 0;
    while (Serial.available() > 0) {
        const char c = static_cast<char>(Serial.read());
        if (c == '\n' || c == '\r') {
            buf[len] = '\0';
            const bool match = strcmp(buf, "BLE_WINDOW") == 0;
            // Hot toggle for USB MSC sharing, on the same line-oriented channel.
            // Deliberately not a BLE opcode or an HTTP route: both are governed
            // by /contracts, and this feature adds no contract surface.
            const bool mscOn = strcmp(buf, "USB_MSC_ON") == 0;
            const bool mscOff = strcmp(buf, "USB_MSC_OFF") == 0;
            len = 0;
            if (match) {
                LOG_INFO(TAG_SYS, "Serial bench wake: BLE_WINDOW received");
                openBleWindowOrForceLow("Serial bench wake");
                lastActivityMs = millis();
            } else if (mscOn || mscOff) {
                // Only the flag flips here; usbMsc::update() in loop() performs
                // the actual handover on this same task.
                usbMsc::setMscAllowed(mscOn);
                lastActivityMs = millis();
            }
        } else if (len < sizeof(buf) - 1) {
            buf[len++] = c;
        } else {
            len = 0;  // overlong line: discard until the next terminator
        }
    }
}

// Serve the button while the device is awake. EXT1 only fires from deep sleep,
// so without this the button is dead for the whole IDLE_TIMEOUT_MS window that
// follows every wake — press #1 works, presses #2..n do nothing until the
// device sleeps again.
//
// Non-blocking by construction: buttonPress::poll() is millis()-based, so
// calling it once per loop() iteration keeps HTTP being served instead of
// spinning like the wake-path classifier does.
//   short press -> capture a photo
//   long press  -> force Low energy: when a Wi-Fi transport is active, run the
//                  same switch-to-BLE path as `POST /transport {"ble"}`
//                  (physical escape hatch); otherwise start BLE advertising if
//                  it isn't already running
void handleButtonWhileAwake() {
    const bool held = digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW;

    if (s_awaitButtonRelease) {
        s_awaitButtonRelease = held;
        return;
    }

    if (!s_buttonArmed) {
        if (!held) {
            return;
        }
        buttonPress::begin(/*held=*/true);
        s_buttonArmed = true;
    }

    const buttonPress::PressPhase phase = buttonPress::poll(held);
    if (phase == buttonPress::PressPhase::Idle) {
        return;  // still measuring
    }

    if (phase == buttonPress::PressPhase::Long) {
        openBleWindowOrForceLow("Long press");
    } else {
        LOG_INFO(TAG_SYS, "Short press: capturing photo");
        (void)requestCapture(/*waitForDone=*/false);
        // Same activity promotion handleBleCommand() applies: a deliberate
        // capture is user activity, so it lifts the session out of the 2-min
        // advertising window and onto the full idle timeout.
        if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
            s_connectivityMode = ConnectivityMode::PhotoWake;
            LOG_INFO(TAG_SYS,
                     "Short press during advertising window: promoting to full connectivity mode");
        }
    }

    buttonPress::reset();
    s_buttonArmed = false;
    s_awaitButtonRelease = true;
    lastActivityMs = millis();
}
#endif

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Shared radio teardown + deep sleep: stop HTTP, mDNS, Wi-Fi, stop BLE
// advertising, deinit NimBLE, re-arm EXT1 wake, enter deep sleep. Called only
// from loop() (single-threaded); never returns.
static void shutdownRadiosAndDeepSleep() {
    // Past this point the blocking waits below are expected to exceed the
    // loopTask budget, and there is nothing to recover into — we are going to
    // deep sleep either way.
    releaseWatchdogForShutdown();
    // Take the card back from any USB host BEFORE waiting on the camera: the
    // capture path cannot complete while MSC still owns the card, and sleeping
    // with the host holding a mounted volume risks the FAT. No-op unless
    // USB_MSC=1.
    usbMsc::prepareForSleep();
    waitForCaptureIdle();  // never sleep mid SD write (Core-1 capture)
    httpServer::stop();
    mdnsManager::stop();
    wifiManager::disconnect();
    // Route the radio down through teardown() rather than a bare
    // NimBLEDevice::deinit(true): it drains in-flight notifiers, gives the
    // queued Status PDU (GOING_TO_SLEEP) its flush window, and quiesces the
    // log_ble_stream task before the characteristics are freed. It is also
    // idempotent, so a device already switched to Wi-Fi (BLE torn down) no
    // longer double-deinits.
    bleConnectivity::teardown();
    rgbLed::setRGB(0, 0, 0);  // all channels dark entering sleep (esp32_spec.md §4.5.9)
    LOG_INFO(TAG_BLE, "Radios shutdown complete");
    enterDeepSleep();  // arms EXT1, logs "Entering deep sleep", Serial.flush(),
                       // esp_deep_sleep_start()
}

// Pre-sleep shutdown with notice (inactivity timeout + SLEEP command only,
// per gatt-profile.yaml:50-55). Emits `GOING_TO_SLEEP` on the Status
// characteristic, then tears down and sleeps. The bounded flush window that
// lets the notify reach the air (`cfg::BLE_NOTIFY_FLUSH_MS`) lives inside
// bleConnectivity::teardown(), which the shutdown path below calls — one
// implementation for both the sleep and the transport-switch teardown.
static void enterDeepSleepWithNotice() {
    rgbLed::fadeToSleep();  // blocking magenta fade, ~255 ms (esp32_spec.md §4.5.8)
    LOG_INFO(TAG_SYS, "Emitting GOING_TO_SLEEP before deep sleep");
    bleConnectivity::notifyStatus(cfg::BLE_PAYLOAD_GOING_TO_SLEEP);
    shutdownRadiosAndDeepSleep();
}
#endif

// cppcheck-suppress unusedFunction
void loop() {
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    rgbLed::tick();  // pump non-blocking animations (advertising blink /
                     // command-flash auto-revert) — esp32_spec.md §4.3 / §4.4
    handleButtonWhileAwake();
    handleSerialBenchWake();  // `BLE_WINDOW` over USB serial == long press
    // Settle SD-card ownership before any handler below can touch the card.
    // No-op unless USB_MSC=1.
    usbMsc::update();
    httpServer::handleClient();
    // BLE central left → drop Wi-Fi before processing a queued CONNECT that
    // belonged to the departed session.
    processBleCentralDisconnect();
    // Drain deferred CONNECT / START_AP / HOTSPOT / SCAN_WIFI off the NimBLE
    // host task (see PendingWifiOp). Must run before idle-timeout checks so a
    // just-queued provision is not raced by deep sleep.
    processPendingWifiOp();
    processPendingSwitch();
    // After processPendingSwitch so an in-flight switch owns the radio for the
    // whole tick, and before the shutdown/idle checks below so the deep-sleep
    // guard sees this tick's teardown decision.
    processSoftApLifetime();
    processPendingCapture();

    switch (s_shutdownRequest) {
        case ShutdownRequest::TransferComplete:
            // No GOING_TO_SLEEP on this path (contract: the notice is only
            // for inactivity-timeout + SLEEP, per gatt-profile.yaml:50-55).
            LOG_INFO(TAG_BLE, "Shutting down radios (TRANSFER_COMPLETE)");
            shutdownRadiosAndDeepSleep();
            return;  // never reached

        case ShutdownRequest::SleepWithNotice:
            LOG_INFO(TAG_BLE, "Sleep requested (SLEEP command)");
            enterDeepSleepWithNotice();
            return;  // never reached

        case ShutdownRequest::None:
            break;
    }

    // A phone pulling photos is the device being USED, and under the
    // exclusivity invariant there is no BLE heartbeat left to prove it — so a
    // live SoftAP (or one inside its flush window) suppresses the sleep check.
    // This cannot strand the device awake: the AP is itself bounded by
    // SOFTAP_IDLE_TIMEOUT_MS, and shutdownSoftApSurface's lastActivityMs
    // reset grants exactly one IDLE_TIMEOUT_MS reconnect window over the BLE
    // advertising it restores (see there) before the idle branch below sleeps
    // the device. The extra SOFTAP_TEARDOWN_GRACE_MS after the radio drops
    // is deliberate slack for final ACKs/FINs — never sleep in the same tick the
    // AP came down. Station count needs no term here: processSoftApLifetime()
    // defers the AP's own idle deadline while a station is associated (a joined
    // client IS presence — user decision reversing the earlier "associated but
    // silent" rule), so isSoftApActive() stays true for as long as one is.
    const bool apBusy =
        wifiManager::isSoftApActive() || s_apStopAtMs != 0 ||
        !wifiManager::deadlineReached(millis(), s_apStoppedAtMs + cfg::SOFTAP_TEARDOWN_GRACE_MS);

    // Same suppression for a USB host holding the card. Cutting power while the
    // host has the volume mounted (and dirty FAT cache) is the most likely
    // corruption path we can actually control. Always false unless USB_MSC=1.
    const bool mscBusy = usbMsc::isMscActive();

    // An ESTABLISHED link is never idled out. Once the app is connected — over
    // BLE with a central attached, or over any Wi-Fi transport — going to sleep
    // is the app's decision to make, not a timer's: SLEEP over BLE,
    // POST /sleep over HTTP, or TRANSFER_COMPLETE. A phone that is connected but
    // quiet (screen off, user watching the nursery rather than tapping) was
    // being disconnected out from under itself at IDLE_TIMEOUT_MS.
    //
    // The cost is real and deliberate: with a central attached and no explicit
    // sleep request, nothing here will ever power the device down. The
    // advertising-window branch below still bounds the case that matters for
    // battery — a long press that NOBODY connects to.
    const bool linkEstablished =
        bleConnectivity::isCentralConnected() || isWifiTransport(s_activeTransport);

    if (!cfg::SLEEP_DISABLED && !apBusy && !mscBusy && !linkEstablished &&
        millis() - lastActivityMs > cfg::IDLE_TIMEOUT_MS) {
        LOG_INFO(TAG_SYS, "Idle timeout reached, entering deep sleep with notice");
        enterDeepSleepWithNotice();
    }

    // Mode-aware idle timeout. The 2-min advertising window is anchored at
    // the long-press threshold-crossing instant (s_modeStartMs, NOT
    // lastActivityMs), so a held press does not "consume" the window budget.
    // Promotion from LongPressWindow -> PhotoWake (in noteBleActivity, on ANY
    // write including PING) makes subsequent idle checks fall into the branch
    // above — so a session that connected and proved itself once can never
    // reach this branch again, even after its central drops (it gets the full
    // IDLE_TIMEOUT_MS reconnect grace instead of an instant, notice-free sleep
    // on a stale window deadline).
    // Same SoftAP suppression as the idle branch above: an advertising window
    // that elapses while a phone is mid-transfer over the AP must not sleep.
    //
    // `linkEstablished` for the same reason as above: the window is time for
    // SOMEONE TO CONNECT. While they are connected it must never fire.
    if (!cfg::SLEEP_DISABLED && !apBusy && !mscBusy && !linkEstablished &&
        s_connectivityMode == ConnectivityMode::LongPressWindow) {
        if (millis() - s_modeStartMs > cfg::BLE_ADVERTISING_WINDOW_MS) {
            LOG_INFO(TAG_SYS,
                     "BLE advertising window elapsed (%lu ms), "
                     "entering deep sleep",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            // No GOING_TO_SLEEP here either — contract lists only
            // inactivity-timeout + SLEEP as notice triggers.
            rgbLed::setRGB(0, 0, 0);  // instant dark, no fade (esp32_spec.md §4.5.10)
            shutdownRadiosAndDeepSleep();
        }
    }

    // loopTask shares Core 0 with WiFi/BLE and Arduino only auto-yields on
    // UNICORE builds, so yield explicitly — IDLE0 needs to run even though it
    // is no longer watchdog-subscribed.
    delay(1);
    // Feed the watchdog that configureWatchdogForConnectivity() armed on this
    // task. Placed at the very end so any path that returns early above
    // (shutdown requests, which never come back) does not feed it needlessly.
    (void)esp_task_wdt_reset();
#endif
}
