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
// On any non-PING app-level BLE command during LongPressWindow, the device
// promotes to PhotoWake for the rest of the session (see handleBleCommand).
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
static ActiveTransport s_activeTransport = ActiveTransport::Idle;

static const char* activeKindOf(ActiveTransport kind) {
    switch (kind) {
        case ActiveTransport::BleActive:    return "ble";
        case ActiveTransport::WifiSta:      return "wifi_sta";
        case ActiveTransport::WifiAp:       return "wifi_ap";
        case ActiveTransport::WifiHotspot:   return "wifi_hotspot";
        case ActiveTransport::Idle: default: return "idle";
    }
}
// External linkage so HttpServer::handleStatus (POST /status / GET /status in
// the feature) reports `current_transport` consistently with the BLE
// `TRANSPORT:<kind>` emit, including the `ble` kind (the gap wifiManager::
// transportKind() cannot close — esp32_spec §4.1).
const char* activeTransportKind() {
    return activeKindOf(s_activeTransport);
}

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
    LOG_INFO(TAG_SYS, "transport %s -> %s (core=%d, %s)",
             activeKindOf(old), activeKindOf(newKind),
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
static TaskHandle_t s_captureTaskHandle = nullptr;
static SemaphoreHandle_t s_captureDoneSem = nullptr;
#if LOG_ENABLE_FILE
static bool s_loggerFileStarted = false;
#endif

// Deferred Wi-Fi / scan / pref work. CONNECT / START_AP / HOTSPOT / SCAN_WIFI /
// SET_PREF must NOT run on the NimBLE host task: its stack is only ~4 KB (see
// CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE), and `logger::log` alone parks ~1 KB of
// arrays on the frame. Mirror the ShutdownRequest pattern: GATT onWrite only
// queues; loop() polls the non-blocking WifiManager FSM.
enum class PendingWifiOp : uint8_t {
    None,
    Connect,
    StartAp,
    Hotspot,
    ScanWifi,
    BootRejoin,  // load NVS creds → connect; on fail → ScanWifi
    BootScan,
};
static volatile PendingWifiOp s_pendingWifiOp = PendingWifiOp::None;
static String s_pendingWifiSsid;
static String s_pendingWifiPassword;
// In-flight radio work (connect/scan). Kept until poll reaches a terminal state
// so queueWifiOp rejects overlapping requests and loop() can yield each tick.
static PendingWifiOp s_activeWifiOp = PendingWifiOp::None;
static bool s_saveCredsOnSuccess = false;
static const char* s_bringUpLabel = "STA";

// Pending transport switch (esp32_spec §4.3). Set in handleBleCommand's SWITCH
// arm (NimBLE host task) and consumed by loop()'s Wi-Fi FSM success/fail paths
// and processPendingSwitch():
//   * Wifi — SWITCH:wifi over BLE reuses PendingWifiOp::BootRejoin (loads NVS
//     STA creds); on success finalizeWifiBringUp→setActiveTransport(WifiSta)
//     emits TRANSPORT:wifi_sta. On failure (no creds / connect failed)
//     failActiveWifiOp emits SWITCH_FAILED:wifi and the device stays on BLE.
//   * BleWaiting — SWITCH:ble over BLE / HTTP sets this; processPendingSwitch
//     tears Wi-Fi down + re-advertises BLE and polls bleConnectivity::
//     isLinkReadyEmitted() bounded by BLE_SWITCH_WAIT_LINK_READY_MS. On
//     LINK_READY → setActiveTransport(BleActive). On timeout →
//     SWITCH_FAILED:ble + revert to Wi-Fi.
//   * BleReverting — after a SWITCH:ble timeout, attempts up to 3 STA
//     rejoins via NVS creds; on success → Wifi; on 3rd failure → SoftAP
//     (esp32_spec §4.3 emergency recovery).
// The explicit re-entrancy guard is §5 #7; the in-flight-work (capture/upload)
// rejection is §5 #8; full inactive-radio teardown #9; HTTP POST /transport #12.
enum class PendingSwitch : uint8_t {
    None,
    Wifi,
    BleWaiting,
    BleReverting,
};
static volatile PendingSwitch s_pendingSwitch = PendingSwitch::None;
// Sub-state for BleWaiting/BleReverting (read/written from loop() only — Core 0).
static uint32_t s_switchBleWaitStartMs = 0;
static uint8_t s_switchBleRevertAttempts = 0;

bool transportSwitchPending() {
    return s_pendingSwitch != PendingSwitch::None;
}

// True iff a capture or an HTTP upload is in flight — feature.md §2.3.1
// Lock/Busy. A SWITCH:<kind> arriving while this is true is REJECTED: the
// in-flight op is NOT aborted, the active transport is unchanged, no
// SWITCHING: is emitted. BLE emits SWITCH_FAILED:<kind>; HTTP responds 409
// {"error":"CAPTURE_IN_PROGRESS"} / {"error":"UPLOAD_IN_PROGRESS"} (§5 #12).
bool transportCaptureOrUploadInFlight() {
    return s_captureInFlight || httpServer::isUploading();
}

// SET_PREF NVS write deferred off the NimBLE host task.
static volatile bool s_pendingSetPref = false;
static String s_pendingPrefValue;

// Set from NimBLE onDisconnect; consumed in loop() to tear down Wi-Fi/HTTP/mDNS
// when the app leaves. Also aborts an in-flight CONNECT that finishes after the
// central is already gone.
static volatile bool s_bleCentralGone = false;

// Any Command write proves the app is still there, so it defers the idle
// timeout. Registered as bleConnectivity's ActivityCallback so the PING
// keep-alive — answered inside onWrite and deliberately never routed to
// handleBleCommand — still resets the timer. Without this a heartbeating app
// was deep-slept out from under after cfg::IDLE_TIMEOUT_MS, which is exactly
// what the heartbeat exists to prevent (feature.md §2). Also transitions
// s_activeTransport Idle → BleActive on the first app-level BLE activity
// after a cold boot or after the Wi-Fi teardown path leaves the device in
// BLE-only advertising — emitting `TRANSPORT:ble` closes the gap that
// `wifiManager::transportKind()` only filled with `wifi_*|idle`.
void noteBleActivity() {
    lastActivityMs = millis();
    if (s_activeTransport == ActiveTransport::Idle) {
        setActiveTransport(ActiveTransport::BleActive, "first BLE activity");
    }
}

// Same role as noteBleActivity for the LAN path — HTTP traffic also counts as
// liveness so an actively-used device is not deep-slept while BLE is quiet.
void noteHttpActivity() { lastActivityMs = millis(); }

// Flag Wi-Fi teardown for loop(). Must not touch WiFi/HTTP/mDNS here.
void noteBleCentralDisconnected() { s_bleCentralGone = true; }

// Drop HTTP + mDNS + Wi-Fi after the BLE central leaves. BLE advertising is
// already restarted inside onDisconnect — only the LAN path goes down. After
// the teardown the device has no central and no Wi-Fi, so the active
// transport is `idle` (a transient gap — a re-connect or a future SWITCH
// re-establishes `ble`/`wifi_*`). Per esp32_spec §4.1 the Wi-Fi teardown
// transition is `BleActive` if a BLE central is still connected, `Idle`
// otherwise; on this path the central has already gone → Idle.
static void tearDownWifiAfterBleDisconnect() {
    LOG_INFO(TAG_SYS, "BLE central gone — disconnecting Wi-Fi / HTTP / mDNS");
    // Cancel queued + in-flight connect/scan for the departed session.
    s_pendingWifiOp = PendingWifiOp::None;
    s_activeWifiOp = PendingWifiOp::None;
    s_pendingWifiSsid = "";
    s_pendingWifiPassword = "";
    s_pendingSetPref = false;
    wifiManager::cancelAsync();
    httpServer::stop();
    mdnsManager::stop();
    if (wifiManager::getMode() != wifiManager::WifiMode::IDLE) {
        wifiManager::disconnect();
    }
    // BLE advertising already restarted in onDisconnect; restore blue blink.
    rgbLed::onWifiIdle(/*bleCentralConnected=*/false);
    setActiveTransport(ActiveTransport::Idle, "wifi teardown after BLE central gone");
}

static void processBleCentralDisconnect() {
    if (!s_bleCentralGone) {
        return;
    }
    s_bleCentralGone = false;
    tearDownWifiAfterBleDisconnect();
}

// True if the central left while a Wi-Fi op was running on loop().
// Caller must not leave Wi-Fi/HTTP up for a ghost session.
static bool abortWifiIfCentralGone(const char* opLabel) {
    if (!s_bleCentralGone) {
        return false;
    }
    s_bleCentralGone = false;
    LOG_WARNING(TAG_SYS, "%s finished after BLE central left — dropping Wi-Fi",
                opLabel);
    tearDownWifiAfterBleDisconnect();
    return true;
}

// SSID scratch lives in BSS — a 20-entry String array on the stack is unsafe on
// the Arduino loop task once scan + logger frames are nested.
static String s_scanSsids[cfg::WIFI_SCAN_MAX_NETWORKS];

static void finishScanNotify(size_t n) {
    size_t budget = bleConnectivity::maxNotifyPayload()
                  - strlen(cfg::BLE_PAYLOAD_NETWORKS)
                  - 1;
    const String csv =
        wifiManager::buildNetworksCsv(s_scanSsids, n, budget);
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
    s_saveCredsOnSuccess = false;
    s_pendingWifiSsid = "";
    s_pendingWifiPassword = "";
}

// Queue radio-heavy work for loop(). Returns false if a prior op is still
// queued or in flight (caller should emit WIFI_FAILED). Store credentials
// before flipping `s_pendingWifiOp` so loop() never observes a half-written slot.
static bool queueWifiOp(PendingWifiOp op, const String& ssid = "",
                        const String& password = "") {
    if (s_pendingWifiOp != PendingWifiOp::None ||
        s_activeWifiOp != PendingWifiOp::None ||
        wifiManager::isAsyncBusy()) {
        LOG_WARNING(TAG_BLE, "Wi-Fi op busy — rejecting new request");
        return false;
    }
    s_pendingWifiSsid = ssid;
    s_pendingWifiPassword = password;
    s_pendingWifiOp = op;
    return true;
}

// Shared STA/AP/HOTSPOT success path: stack up, notify the central, paint LED.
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
    // R2 #1 inactive-radio full teardown: now that Wi-Fi is the active control
    // channel (TRANSPORT:wifi_* already emitted above), BLE is fully torn
    // down so its command surface is unreachable while Wi-Fi is up. The
    // connected central (if any) sees a clean disconnect analogous to
    // GOING_TO_SLEEP — the onDisconnect side-effect that would tear Wi-Fi
    // back down is suppressed inside teardown() (s_inTeardown flag). A later
    // SWITCH:ble over HTTP will call bleConnectivity::init() (which rebuilds
    // the GATT server since teardown reset s_initialized=false).
    if (s_activeTransport == ActiveTransport::WifiSta ||
        s_activeTransport == ActiveTransport::WifiAp ||
        s_activeTransport == ActiveTransport::WifiHotspot) {
        bleConnectivity::teardown();
    }
}

static void failActiveWifiOp() {
    // CONNECT stretched BLE to coex intervals before WiFi.begin; restore the
    // shorter advertising range when association/DHCP fails while GATT stays.
    bleConnectivity::onWifiDown();
    rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
    if (s_pendingSwitch == PendingSwitch::Wifi) {
        // A SWITCH:wifi bring-up failed (no NVS creds, or STA connect failed).
        // Per feature.md §2.3 step 5 / §2.3.1 emit SWITCH_FAILED:wifi, stay on
        // the prior (BLE) transport, and DO NOT run the BootRejoin→BootScan
        // fallback — provisioning fresh creds is the app's job via CONNECT:.
        s_pendingSwitch = PendingSwitch::None;
        clearActiveWifiOp();
        bleConnectivity::notifySwitchFailed("wifi");
        LOG_WARNING(TAG_SYS, "switch wifi failed (core=%d, reason=%s)",
                    static_cast<int>(xPortGetCoreID()),
                    "no NVS creds / connect failed");
        bleConnectivity::notifyTransport(activeTransportKind());  // re-affirm BLE/Idle
        return;
    }
    if (s_pendingSwitch == PendingSwitch::BleReverting) {
        // A SWITCH:ble timeout revert attempt failed. Per esp32_spec §4.3
        // retry up to 3 STA rejoins, then fall back to SoftAP emergency
        // recovery (TRANSPORT:wifi_ap). Each retry runs through the wifi FSM.
        s_switchBleRevertAttempts++;
        clearActiveWifiOp();
        if (s_switchBleRevertAttempts < 3 && queueWifiOp(PendingWifiOp::BootRejoin)) {
            LOG_WARNING(TAG_SYS,
                        "switch ble revert: STA rejoin attempt %u failed — retrying",
                        static_cast<unsigned>(s_switchBleRevertAttempts));
            return;
        }
        // 3 attempts exhausted (or the Wi-Fi queue is wedged) — SoftAP emergency.
        s_pendingSwitch = PendingSwitch::None;
        s_switchBleRevertAttempts = 0;
        LOG_WARNING(TAG_SYS,
                    "switch ble revert: STA rejoins exhausted — SoftAP recovery");
        if (!queueWifiOp(PendingWifiOp::StartAp)) {
            // Queue wedged even for SoftAP — the device has no active transport
            // surface; surface the final failure for an app observing /status.
            bleConnectivity::notifySwitchFailed("ble");
        }
        return;
    }
    // Boot rejoin has no central yet — still emit WIFI_FAILED for consistency
    // when a central is (or later becomes) subscribed.
    if (s_activeWifiOp != PendingWifiOp::BootScan) {
        bleConnectivity::notifyWifiFailed();
    }
    const bool fallbackScan = (s_activeWifiOp == PendingWifiOp::BootRejoin);
    clearActiveWifiOp();
    if (fallbackScan) {
        LOG_WARNING(TAG_SYS,
                    "Boot rejoin failed — falling back to SCAN_WIFI");
        (void)queueWifiOp(PendingWifiOp::BootScan);
    }
}

static void completeConnectSuccess() {
    if (abortWifiIfCentralGone(s_bringUpLabel)) {
        clearActiveWifiOp();
        return;
    }
    if (s_saveCredsOnSuccess) {
        wifiManager::saveCredentials(s_pendingWifiSsid, s_pendingWifiPassword);
    }
    finalizeWifiBringUp(s_bringUpLabel);
    if (s_activeWifiOp == PendingWifiOp::BootRejoin) {
        LOG_INFO(TAG_SYS, "Auto-reconnect successful");
    }
    // Clear any switch-induced pending state — finalizeWifiBringUp has already
    // emitted TRANSPORT:<wifi_*> (setActiveTransport) closing the switch or
    // the revert. The re-entrancy guard no longer rejects retries.
    if (s_pendingSwitch == PendingSwitch::Wifi ||
        s_pendingSwitch == PendingSwitch::BleReverting) {
        s_pendingSwitch = PendingSwitch::None;
        s_switchBleRevertAttempts = 0;
        s_switchBleWaitStartMs = 0;
    }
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
            s_saveCredsOnSuccess = true;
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
            s_saveCredsOnSuccess = true;
            if (!wifiManager::beginConnect(ssid, password,
                                           wifiManager::WifiMode::HOTSPOT)) {
                failActiveWifiOp();
                return false;
            }
            return true;

        case PendingWifiOp::BootRejoin: {
            LOG_INFO(TAG_SYS, "Boot rejoin starting");
            rgbLed::onWifiProvisioning();
            String storedSsid;
            String storedPass;
            if (!wifiManager::loadCredentials(storedSsid, storedPass)) {
                failActiveWifiOp();
                return false;
            }
            s_pendingWifiSsid = storedSsid;
            s_pendingWifiPassword = storedPass;
            s_bringUpLabel = "STA";
            s_saveCredsOnSuccess = false;
            if (!wifiManager::beginConnect(storedSsid, storedPass,
                                           wifiManager::WifiMode::STA)) {
                failActiveWifiOp();
                return false;
            }
            return true;
        }

        case PendingWifiOp::StartAp:
            LOG_INFO(TAG_BLE, "START_AP executing");
            rgbLed::onWifiProvisioning();
            if (wifiManager::startSoftAP()) {
                s_bringUpLabel = "AP";
                s_saveCredsOnSuccess = false;
                completeConnectSuccess();
            } else {
                failActiveWifiOp();
            }
            return false;

        case PendingWifiOp::ScanWifi:
        case PendingWifiOp::BootScan:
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
// to BleReverting (failActiveWifiOp retries STA rejoin up to 3 times then
// falls back to SoftAP emergency recovery).
static void processPendingSwitch() {
    switch (s_pendingSwitch) {
        case PendingSwitch::None:
        case PendingSwitch::Wifi:
            // Wifi-switch is consumed by the Wi-Fi FSM (pollActiveWifiOp +
            // completeConnectSuccess/failActiveWifiOp); nothing to poll here.
            return;
        case PendingSwitch::BleWaiting: {
            // First-time entry: tear Wi-Fi down + re-advertise BLE, arm timer.
            if (s_switchBleWaitStartMs == 0) {
                httpServer::stop();
                mdnsManager::stop();
                // Cancel any queued/in-flight Wi-Fi op (e.g. an in-progress
                // CONNECT) before disconnecting — mirrors the established
                // tearDownWifiAfterBleDisconnect sequence.
                s_pendingWifiOp = PendingWifiOp::None;
                s_activeWifiOp = PendingWifiOp::None;
                s_pendingWifiSsid = "";
                s_pendingWifiPassword = "";
                wifiManager::cancelAsync();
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
                setActiveTransport(ActiveTransport::BleActive,
                                   "SWITCH:ble LINK_READY");
                s_pendingSwitch = PendingSwitch::None;
                s_switchBleWaitStartMs = 0;
                s_switchBleRevertAttempts = 0;
                LOG_INFO(TAG_SYS, "switch ble SUCCESS (core=%d)",
                         static_cast<int>(xPortGetCoreID()));
                return;
            }
            if (millis() - s_switchBleWaitStartMs >
                cfg::BLE_SWITCH_WAIT_LINK_READY_MS) {
                LOG_WARNING(TAG_SYS,
                            "switch ble timeout (core=%d, waited %lu ms)",
                            static_cast<int>(xPortGetCoreID()),
                            static_cast<unsigned long>(
                                cfg::BLE_SWITCH_WAIT_LINK_READY_MS));
                bleConnectivity::notifySwitchFailed("ble");
                s_pendingSwitch = PendingSwitch::BleReverting;
                s_switchBleWaitStartMs = 0;
                s_switchBleRevertAttempts = 0;
                // Attempt 1: STA rejoin via NVS creds. Subsequent attempts/bail
                // handled in failActiveWifiOp; SoftAP emergency on 3rd fail.
                if (!queueWifiOp(PendingWifiOp::BootRejoin)) {
                    (void)queueWifiOp(PendingWifiOp::StartAp);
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
        case PendingWifiOp::Hotspot:
        case PendingWifiOp::BootRejoin: {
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

        case PendingWifiOp::ScanWifi:
        case PendingWifiOp::BootScan: {
            size_t written = 0;
            const wifiManager::AsyncPoll r = wifiManager::pollScan(
                s_scanSsids, cfg::WIFI_SCAN_MAX_NETWORKS, &written);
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
    // Start a newly queued op in the same tick (e.g. BootRejoin → BootScan
    // fallback) so we do not wait an extra loop() for the next radio step.
    if (s_activeWifiOp == PendingWifiOp::None) {
        (void)startQueuedWifiOp();
    }
}

static void processPendingPref() {
    if (!s_pendingSetPref) {
        return;
    }
    s_pendingSetPref = false;
    const String value = s_pendingPrefValue;
    s_pendingPrefValue = "";
    if (wifiManager::setProvisioningStrategy(value)) {
        bleConnectivity::notifyPref(wifiManager::provisioningStrategyString());
    }
}

void handleBleCommand(const String& command) {
    rgbLed::flashCommand();  // ~100 ms white flash on any Command write
                             // (esp32_spec.md §4.5.6 / §6). PING never reaches here
                             // — it short-circuits inside BleConnectivity::onWrite,
                             // where it emits its own flashCommand(). One flash per
                             // write in either path; the "exactly once per write"
                             // §6 assertion holds.
    // Activity promotion: any command that reaches us means the app did
    // something app-level. PING is short-circuited inside onWrite at
    // BleConnectivity.cpp and never reaches this callback, so it cannot
    // promote — it is a link-level heartbeat (it still defers the idle
    // timeout via noteBleActivity). If we are inside the long-press
    // advertising window, switch to full connectivity idle timeout for the
    // rest of the session so provisioning / commands are not capped at 2 min.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        s_connectivityMode = ConnectivityMode::PhotoWake;
        LOG_INFO(TAG_SYS,
                 "App activity during advertising window: "
                 "promoting to full connectivity mode (idle timeout %lu ms)",
                 static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
    }
    lastActivityMs = millis();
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

        case bleCommandParser::CommandType::GET_PREF: {
            const char* value = wifiManager::provisioningStrategyString();
            LOG_INFO(TAG_BLE, "GET_PREF → PREF:%s", value);
            bleConnectivity::notifyPref(value);
            break;
        }

        case bleCommandParser::CommandType::SET_PREF: {
            // Defer NVS write to loop() — Preferences I/O must not run on the
            // NimBLE host task. Unknown values are rejected there (no PREF: echo).
            s_pendingPrefValue = cmd.value;
            s_pendingSetPref = true;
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
            if (s_activeTransport == ActiveTransport::WifiSta ||
                s_activeTransport == ActiveTransport::WifiAp ||
                s_activeTransport == ActiveTransport::WifiHotspot) {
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
            if (!queueWifiOp(PendingWifiOp::BootRejoin)) {
                // Wi-Fi queue busy (another op pending/active/async-busy). No
                // SWITCHING emitted, active transport unchanged.
                bleConnectivity::notifySwitchFailed("wifi");
                break;
            }
            // Reuse the existing NVS-creds BootRejoin bring-up (wifiManager
            // loads creds); on missing creds failActiveWifiOp emits
            // SWITCH_FAILED:wifi (no BootScan fallback — that fallback is
            // suppressed while a switch is pending).
            bleConnectivity::notifySwitching("wifi");
            s_pendingSwitch = PendingSwitch::Wifi;
            break;
        }

        default:
            LOG_WARNING(TAG_BLE, "Unknown command type");
            break;
    }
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

// cppcheck-suppress unusedFunction
void deinitWatchdogIfActive() {
    // TWDT watches IDLE0 by default. With loopTask pinned to Core 0, a tight
    // loop starves IDLE0 and the TWDT panics ("IDLE0 … CPU 0: loopTask").
    // Unsubscribe idle tasks first — deinit fails with ESP_ERR_INVALID_STATE
    // while any subscriber remains.
#if !CONFIG_FREERTOS_UNICORE
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandleForCPU(0));
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandleForCPU(1));
#else
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandle());
#endif
    (void)esp_task_wdt_delete(nullptr);  // loopTask, if it was subscribed

    const esp_err_t err = esp_task_wdt_deinit();
    if (err == ESP_OK) {
        LOG_INFO(TAG_SYS, "Watchdog de-initialized");
    } else if (err == ESP_ERR_NOT_FOUND) {
        LOG_INFO(TAG_SYS, "Watchdog already de-initialized");
    } else {
        LOG_WARNING(TAG_SYS, "Watchdog deinit failed (%d) — loop must yield",
                    static_cast<int>(err));
    }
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
    deepsleep::generateFilename(filename.data(), filename.size(),
                                static_cast<int32_t>(id));

    {
        storage::SdLock sdGuard;
        if (SD_MMC.exists(filename.data())) {
            LOG_WARNING(TAG_CAM,
                        "Photo id %u collides with an existing file — reconciling",
                        static_cast<unsigned int>(id));
            (void)photoStore::reconcileWithStorage();
            if (!photoStore::reserveId(id)) {
                return false;
            }
            deepsleep::generateFilename(filename.data(), filename.size(),
                                        static_cast<int32_t>(id));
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
static void runCaptureAttempt() {
    uint32_t id = 0;
    const bool ok = capturePhotoToStorage(id);
    if (bleConnectivity::isCentralConnected() && bleConnectivity::isStatusSubscribed()) {
        if (ok) {
            bleConnectivity::notifyPhoto(id);
        } else {
            bleConnectivity::notifyPhotoFailed();
        }
    }
}

// Core-1 photo worker. Blocks on a task notification; each notify runs one
// capture attempt. Ordering matters: the done semaphore is given BEFORE
// s_captureInFlight clears, so a new requester that observes inFlight==false
// is guaranteed the previous give already happened — its drain-then-wait in
// requestCapture() cannot consume a stale give and return early.
// s_captureDoneSem is never null here: startPhotoCaptureTask() creates it
// before the task, and bails out without a task if the alloc fails.
static void photoCaptureTask(void* /*param*/) {
    LOG_INFO(TAG_CAM, "photo_capture task running on core %d",
             static_cast<int>(xPortGetCoreID()));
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
        (void)xSemaphoreTake(s_captureDoneSem, portMAX_DELAY);
    }
    return true;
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
        delay(10);
    }
    if (s_captureInFlight) {
        LOG_WARNING(TAG_SYS, "Capture still in flight after %lu ms — sleeping anyway",
                    static_cast<unsigned long>(MAX_WAIT_MS));
    }
}

static void processPendingCapture() {
    if (!s_captureRequested) {
        return;
    }
    s_captureRequested = false;
    (void)requestCapture(/*waitForDone=*/false);
}

void capturePhoto() {
    (void)requestCapture(/*waitForDone=*/true);
}

static void startPhotoCaptureTask() {
    s_captureDoneSem = xSemaphoreCreateBinary();
    if (s_captureDoneSem == nullptr) {
        LOG_ERROR(TAG_CAM, "photo_capture done semaphore alloc failed");
        return;
    }
    const BaseType_t ok = xTaskCreatePinnedToCore(
        photoCaptureTask,
        "photo_capture",
        cfg::PHOTO_CAPTURE_TASK_STACK,
        nullptr,
        static_cast<UBaseType_t>(cfg::PHOTO_CAPTURE_TASK_PRIORITY),
        &s_captureTaskHandle,
        cfg::PHOTO_CAPTURE_TASK_CORE);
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
        // which is *now* — classifyWakePress() returns the moment the 2 s
        // threshold is crossed, while the button is still held. Subtracting
        // the threshold means a 4 s hold still yields a full 120 s window.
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

    startPhotoCaptureTask();

    startBleStack();
    httpServer::setActivityCallback(noteHttpActivity);

    // Advertise first so the app can connect over BLE while boot Wi-Fi
    // rejoin/scan runs non-blocking on loop() (was blocking setup for ≤10s).
    bleConnectivity::startAdvertising();
    rgbLed::onBleAdvertisingStart();  // LED → advertising blink (esp32_spec.md §4.5.3)

    // Boot Wi-Fi policy (v2 provisioning_strategy) — queued, drained in loop():
    //   rejoin_first (default): BootRejoin; on failure → BootScan.
    //   scan_first: BootScan only.
    const wifiManager::ProvisioningStrategy strategy =
        wifiManager::getProvisioningStrategy();
    if (strategy == wifiManager::ProvisioningStrategy::SCAN_FIRST) {
        LOG_INFO(TAG_SYS, "provisioning_strategy=scan_first — queueing boot scan");
        (void)queueWifiOp(PendingWifiOp::BootScan);
    } else if (wifiManager::hasStoredCredentials()) {
        LOG_INFO(TAG_SYS, "Stored credentials found — queueing boot rejoin");
        (void)queueWifiOp(PendingWifiOp::BootRejoin);
    } else {
        LOG_INFO(TAG_SYS, "No stored credentials, BLE advertising only");
    }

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

    // Stay awake to serve BLE provisioning + HTTP; loop() pumps the HTTP server and
    // deep-sleeps on TRANSFER_COMPLETE or after IDLE_TIMEOUT_MS of inactivity. The
    // task watchdog is released so the long-lived loop doesn't trip it.
    deinitWatchdogIfActive();
    lastActivityMs = millis();
    LOG_INFO(TAG_SYS, "Connectivity mode active (idle timeout %lu ms)",
             static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
#endif
}

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Serve the button while the device is awake. EXT1 only fires from deep sleep,
// so without this the button is dead for the whole IDLE_TIMEOUT_MS window that
// follows every wake — press #1 works, presses #2..n do nothing until the
// device sleeps again.
//
// Non-blocking by construction: buttonPress::poll() is millis()-based, so
// calling it once per loop() iteration keeps HTTP being served instead of
// spinning like the wake-path classifier does.
//   short press -> capture a photo
//   long press  -> start BLE advertising if it isn't already running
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
        if (bleConnectivity::isAdvertising()) {
            LOG_INFO(TAG_BLE, "Long press: BLE already advertising, nothing to do");
        } else {
            LOG_INFO(TAG_BLE, "Long press: starting BLE advertising");
            bleConnectivity::startAdvertising();
            rgbLed::onBleAdvertisingStart();  // LED → advertising blink (§4.5.3)
        }
        // Re-anchor the window so the user gets a full budget from this press.
        // Only meaningful in LongPressWindow mode; the ColdBoot / PhotoWake
        // idle timeout is longer and must not be shortened by a long press.
        if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
            s_modeStartMs = millis();
        }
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
    waitForCaptureIdle();  // never sleep mid SD write (Core-1 capture)
    httpServer::stop();
    mdnsManager::stop();
    wifiManager::disconnect();
    bleConnectivity::stopAdvertising();
    NimBLEDevice::deinit(true);
    rgbLed::setRGB(0, 0, 0);  // all channels dark entering sleep (esp32_spec.md §4.5.9)
    LOG_INFO(TAG_BLE, "Radios shutdown complete");
    configureExt1Wakeup();
    enterDeepSleep();  // logs "Entering deep sleep", Serial.flush(),
                       // esp_deep_sleep_start()
}

// Pre-sleep shutdown with notice (inactivity timeout + SLEEP command only,
// per gatt-profile.yaml:50-55). Emits `GOING_TO_SLEEP` on the Status
// characteristic, takes a bounded flush window (`cfg::SLEEP_NOTIFY_FLUSH_MS`)
// so the notify reaches the air, then tears down and sleeps.
static void enterDeepSleepWithNotice() {
    rgbLed::fadeToSleep();  // blocking magenta fade, ~255 ms (esp32_spec.md §4.5.8)
    LOG_INFO(TAG_SYS, "Emitting GOING_TO_SLEEP before deep sleep");
    bleConnectivity::notifyStatus(cfg::BLE_PAYLOAD_GOING_TO_SLEEP);
    delay(cfg::SLEEP_NOTIFY_FLUSH_MS);  // bounded; see Config.h comment
    shutdownRadiosAndDeepSleep();
}
#endif

// cppcheck-suppress unusedFunction
void loop() {
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    rgbLed::tick();  // pump non-blocking animations (advertising blink /
                     // command-flash auto-revert) — esp32_spec.md §4.3 / §4.4
    handleButtonWhileAwake();
    httpServer::handleClient();
    // BLE central left → drop Wi-Fi before processing a queued CONNECT that
    // belonged to the departed session.
    processBleCentralDisconnect();
    // Drain deferred CONNECT / START_AP / HOTSPOT / SCAN_WIFI / boot policy
    // and SET_PREF off the NimBLE host task (see PendingWifiOp). Must run
    // before idle-timeout checks so a just-queued provision is not raced by
    // deep sleep.
    processPendingWifiOp();
    processPendingSwitch();
    processPendingPref();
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

    if (millis() - lastActivityMs > cfg::IDLE_TIMEOUT_MS) {
        LOG_INFO(TAG_SYS, "Idle timeout reached, entering deep sleep with notice");
        enterDeepSleepWithNotice();
    }

    // Mode-aware idle timeout. The 2-min advertising window is anchored at
    // the long-press threshold-crossing instant (s_modeStartMs, NOT
    // lastActivityMs), so a held press does not "consume" the window budget.
    // Promotion from LongPressWindow -> PhotoWake (in handleBleCommand) makes
    // subsequent idle checks fall into the 5-min branch above.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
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

    // loopTask shares Core 0 with WiFi/BLE. Without a tick delay IDLE0 never
    // runs and the task WDT aborts ("IDLE0 … CPU 0: loopTask") under scan/coex
    // load. Arduino only auto-yields on UNICORE builds.
    delay(1);
#endif
}
