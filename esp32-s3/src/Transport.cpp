#include "Transport.h"

#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

#include <atomic>

#include "BleConnectivity.h"
#include "BootConfig.h"
#include "CaptureService.h"
// Supplies commands::startBleStack() for the diagnostic-boot fallback in
// failActiveWifiOp(): a failed diagnostic Wi-Fi bring-up never started BLE, so
// without it the device would be left with no radio at all.
#include "CommandSurface.h"
#include "Config.h"
#include "HttpServer.h"
#include "Logger.h"
#include "MdnsManager.h"
#include "PowerSession.h"
#include "RgbLed.h"
#include "WifiManager.h"

namespace transport {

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
// handlers. Atomic, not volatile: this value gates the exclusivity teardown
// in finalizeWifiBringUp, and a cross-core torn/reordered store is exactly
// the failure volatile does not rule out.
static std::atomic<ActiveTransport> s_activeTransport{ActiveTransport::Idle};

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

// Pending transport switch (esp32_spec §4.3, Amendment 7). Set in
// handleBleCommand's SWITCH arm (NimBLE host task) / the HTTP `POST /bluetooth`
// backend and consumed by processPendingSwitch() on loop():
//   * BleWaiting — the COEXISTENCE window. The live Wi-Fi transport is KEPT
//     (HTTP keeps answering), the driver is put back at MIN_MODEM, NimBLE is
//     brought up beside it and advertises, and loop() polls
//     bleConnectivity::isLinkReadyEmitted() bounded by
//     BLE_SWITCH_WAIT_LINK_READY_MS. On LINK_READY → TRANSPORT:ble goes out
//     over the NEW link (the app's confirmation) and only then is Wi-Fi torn
//     down. On timeout → SWITCH_FAILED:ble, BLE is dropped again and the
//     device is exactly where it started — in the link itself, because it
//     never left. (The former revert ladder — origin rejoin from a RAM
//     snapshot / SoftAP recovery — is gone with the window it compensated
//     for; its Wi-Fi restart beside an advertising NimBLE is also what hit
//     the coex abort on the bench.)
// (The former Wifi enumerator is gone with SWITCH:wifi: it meant "rejoin the
// stored network", and nothing is stored — both SWITCH:wifi and POST
// switch-to-wifi requests refuse outright.)
// The explicit re-entrancy guard is §5 #7; the in-flight-work (capture/upload)
// rejection is §5 #8; full inactive-radio teardown #9; HTTP POST /bluetooth #12.
enum class PendingSwitch : uint8_t {
    None,
    BleWaiting,
};
static volatile PendingSwitch s_pendingSwitch = PendingSwitch::None;
// Sub-state for BleWaiting (read/written from loop() only — Core 0).
static uint32_t s_switchBleWaitStartMs = 0;

bool transportSwitchPending() { return s_pendingSwitch != PendingSwitch::None; }

// True iff a capture or an HTTP upload is in flight — feature.md §2.3.1
// Lock/Busy. A SWITCH:<kind> arriving while this is true is REJECTED: the
// in-flight op is NOT aborted, the active transport is unchanged, no
// SWITCHING: is emitted. BLE emits SWITCH_FAILED:<kind>; HTTP responds 409
// {"error":"CAPTURE_IN_PROGRESS"} / {"error":"UPLOAD_IN_PROGRESS"} (§5 #12).
bool transportCaptureOrUploadInFlight() {
    return capture::isInFlight() || httpServer::isUploading();
}

// Set from NimBLE onDisconnect; consumed in loop() to tear down Wi-Fi/HTTP/mDNS
// when the app leaves. Also aborts an in-flight CONNECT that finishes after the
// central is already gone.
// Atomic for the same reason as s_activeTransport: set on the NimBLE host
// task, consumed (and now also cleared post-teardown) on loopTask.
static std::atomic<bool> s_bleCentralGone{false};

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
void cancelPendingWifiWork() {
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

// Reachable in two windows only: the Wi-Fi establishing window (the central
// leaves while a CONNECT / START_AP is still in flight, before the bring-up
// finalises — outside it BLE is fully torn down, finalizeWifiBringUp) and the
// SWITCH:ble coexistence window, where a central that connected and dropped
// again BEFORE subscribing must NOT cost the user the Wi-Fi link: the switch
// simply keeps waiting (NimBLE's onDisconnect already resumed advertising) and
// the bounded timeout decides. Within the establishing window the pre-existing
// behaviour is kept:
// STA / HOTSPOT drop on "central left → Wi-Fi down" — those links live on
// someone else's network, were provisioned for one app session, and offer no
// client-presence signal equivalent to softAPgetStationNum() — so a BLE
// disconnect is the only evidence available that nobody is there. A SoftAP
// has that evidence and its own timeout, so it is kept; do not collapse the
// two branches.
void processBleCentralDisconnect() {
    if (!s_bleCentralGone) {
        return;
    }
    s_bleCentralGone = false;
    if (s_pendingSwitch == PendingSwitch::BleWaiting) {
        LOG_INFO(TAG_SYS, "BLE central gone mid-switch — Wi-Fi kept, still waiting for LINK_READY");
        return;
    }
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

static void finalizeWifiBringUp(const char* connectedModeLabel) {
    // BLE-side success contract first: the app learns the IP over BLE, so
    // every notify below needs the GATT link that teardown() will destroy.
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
            // Every caller resolves the mode before entering (see
            // completeConnectSuccess / startQueuedWifiOp), so this is a state
            // machine bug — but the teardown below still runs: exclusivity
            // must not hinge on the transport label being mapped.
            LOG_ERROR(TAG_SYS,
                      "finalizeWifiBringUp: unexpected WifiMode=%d — "
                      "exclusivity teardown still enforced",
                      static_cast<int>(wifiManager::getMode()));
            break;
    }
    // Exclusivity invariant (exclusive-energy-modes): while ANY Wi-Fi
    // transport is active, BLE is fully torn down — no central can connect,
    // and the command surface is HTTP only. This runs UNCONDITIONALLY on
    // every successful bring-up: BLE CONNECT:, START_AP, HOTSPOT (teardown()
    // is idempotent). The one sanctioned overlap is the SWITCH:ble
    // coexistence window (processPendingSwitch), which ends in the other
    // direction — Wi-Fi down once the BLE link is confirmed.
    // The mixed model this replaces did not work: with a BLE central
    // connected the shared 2.4 GHz radio is time-sliced by RF coexistence
    // and TCP through the SoftAP mostly blackholes (hardware-observed: 0-1
    // HTTP requests served in ~40 s).
    //
    // The old boot-rejoin hazard ("deinits NimBLE seconds into boot") is now
    // the design: boot rejoin success MEANS High energy — the device is
    // reachable at http://baby.local (mDNS, started below). The ways back to
    // Low energy (BLE) are `POST /bluetooth` / SWITCH:ble (BLE raised beside
    // the link, which is dropped once the app subscribes), the SoftAP teardown path
    // (idle timeout / AP loss → shutdownSoftApSurface restores advertising),
    // the physical long-press escape hatch (handleButtonWhileAwake), and —
    // after an unrecovered STA loss — the idle-timeout deep sleep whose next
    // wake advertises BLE again.
    //
    // Ordering: the success notifies queued above (CONNECTED:, WIFI_READY:,
    // TRANSPORT:wifi_*) MUST be emitted BEFORE teardown() — its notifier
    // quiesce + BLE_NOTIFY_FLUSH_MS window is what flushes those PDUs to the
    // air before NimBLE deinit frees the characteristics.
    LOG_INFO(TAG_SYS, "wifi active: BLE torn down (exclusive)");
    bleConnectivity::teardown();
    // Only legal AFTER the deinit above (ESP-IDF aborts on PS_NONE with BT
    // enabled). Without this the AP ran under MIN_MODEM for its whole
    // life: preferWifiCoex() sets it at bring-up while BLE is still up and
    // nothing ever lifted it — measurable latency/jitter on every HTTP
    // exchange the app times against a 4 s poll budget.
    wifiManager::disablePowerSave();
    // A STA that reached this point via BLE provisioning ASSOCIATED under
    // MIN_MODEM (mandatory with BT up), and the PM=0 frame the call above
    // triggers rides the tail of the coex-degraded teardown window. If the AP
    // misses it, it serves this STA at DTIM pace only — hardware-observed
    // 60–1700 ms ping RTT at 0 % loss. Re-announce on the now-clean radio.
    // Redundant (harmless) on the /config.json boot path where BLE never ran.
    if (wifiManager::getMode() == wifiManager::WifiMode::STA) {
        wifiManager::reassertLinkPowerState();
    }
    // Consume a disconnect flag raised inside the notify/flush window above
    // so the NEXT tick's processBleCentralDisconnect() cannot tear down the
    // Wi-Fi just raised. After teardown() the NimBLE host task (the flag's
    // only writer) is dead, so this close is complete — until a SWITCH:ble
    // brings BLE back beside this link, and that window guards itself
    // (processBleCentralDisconnect's BleWaiting arm).
    s_bleCentralGone = false;
    // LAN surface LAST: between httpServer::start() and here nothing can
    // serve a request, so no client ever talks TCP into the coex-starved
    // PREFER_WIFI + MIN_MODEM hand-off window. This also fixes the serial
    // ordering the e2e witnesses assert: "BLE torn down" always precedes
    // "HTTP server started".
    mdnsManager::start();
    httpServer::start();
}

static void failActiveWifiOp() {
    // CONNECT stretched BLE to coex intervals before WiFi.begin; restore the
    // shorter advertising range when association/DHCP fails while GATT stays.
    bleConnectivity::onWifiDown();
    rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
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

    // Diagnostic Wi-Fi boot only: BLE was never started, so a failed bring-up
    // would otherwise leave the device with no radio at all. One stock-timeout
    // attempt was made; stock behavior IS the fallback.
    if (bootConfig::active() && !bleConnectivity::isInitialized()) {
        LOG_WARNING(TAG_SYS, "diagnostic wifi boot failed — falling back to stock BLE boot");
        commands::startBleStack();
        bleConnectivity::startAdvertising();
        rgbLed::onBleAdvertisingStart();
    }
}

static void completeConnectSuccess() {
    if (abortWifiIfCentralGone(s_bringUpLabel)) {
        clearActiveWifiOp();
        return;
    }
    finalizeWifiBringUp(s_bringUpLabel);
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
            // Channel override is 0 (stock) outside a diagnostic wifi_ap boot.
            if (wifiManager::startSoftAP(bootConfig::get().softApChannel)) {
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

// SWITCH:ble state machine — esp32_spec §4.3, R1 #2 + Amendment 7. Runs from
// loop() only (Core 0). The BLE/HTTP arm sets s_pendingSwitch = BleWaiting and
// emits SWITCHING:ble; this dispatcher opens the coexistence window (BLE up
// beside the KEPT Wi-Fi link), polls bleConnectivity::isLinkReadyEmitted()
// bounded by cfg::BLE_SWITCH_WAIT_LINK_READY_MS (≤ 30 s cap), and on
// LINK_READY confirms TRANSPORT:ble over the new link before tearing the old
// one down. On timeout → SWITCH_FAILED:ble and BLE goes away again; Wi-Fi was
// never touched, so there is nothing to revert.
void processPendingSwitch() {
    switch (s_pendingSwitch) {
        case PendingSwitch::None:
            return;
        case PendingSwitch::BleWaiting: {
            // First-time entry: open the coexistence window. Wi-Fi stays up
            // and keeps serving (the phone still has its transport while the
            // new one comes up); BLE is raised beside it and advertises.
            if (s_switchBleWaitStartMs == 0) {
                // Modem sleep back in the DRIVER before NimBLE init — a Wi-Fi
                // at PS_NONE beside the BT controller is an ESP-IDF abort.
                wifiManager::enableModemSleepForBle();
                // init() is idempotent if BLE is already alive (a central
                // asked over GATT); post-exclusivity it rebuilds NimBLE.
                bleConnectivity::init();
                bleConnectivity::startAdvertising();
                rgbLed::onBleDisconnected();  // advertising blink
                s_switchBleWaitStartMs = millis();
                LOG_INFO(TAG_SYS, "switch ble START — BLE advertising beside %s, Wi-Fi kept up (core=%d)",
                         activeTransportKind(), static_cast<int>(xPortGetCoreID()));
                return;  // next loop tick polls isLinkReadyEmitted
            }
            if (bleConnectivity::isLinkReadyEmitted()) {
                // The app subscribed on the new link: confirm over it FIRST
                // (TRANSPORT:ble rides the BLE link, which stays up), then
                // drop the old transport. Order matters for the app: it sees
                // the confirmation before the HTTP surface goes away.
                setActiveTransport(ActiveTransport::BleActive, "SWITCH:ble LINK_READY");
                httpServer::stop();
                mdnsManager::stop();
                cancelPendingWifiWork();
                if (wifiManager::getMode() != wifiManager::WifiMode::IDLE) {
                    wifiManager::disconnect();  // AP or STA; logs its own line
                }
                bleConnectivity::onWifiDown();  // back to the tight conn params
                // Hand the LED from Wi-Fi (solid green) to BLE. onBleConnected()
                // would no-op here — wifiOwnsLed() is still true because the RGB
                // state is WifiConnected — so use the explicit "Wi-Fi released
                // the LED" transition, which is ungated and paints solid blue
                // for the subscribed central (LINK_READY) or the advertising
                // blink if it dropped in the same tick.
                rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
                s_pendingSwitch = PendingSwitch::None;
                s_switchBleWaitStartMs = 0;
                LOG_INFO(TAG_SYS, "switch ble SUCCESS — Wi-Fi torn down after LINK_READY (core=%d)",
                         static_cast<int>(xPortGetCoreID()));
                return;
            }
            if (millis() - s_switchBleWaitStartMs > cfg::BLE_SWITCH_WAIT_LINK_READY_MS) {
                // Nobody subscribed: close the window. Wi-Fi never went down,
                // so "revert to the mode the switch started from" is a no-op
                // in the link itself. The two notifies only reach a central
                // that connected without subscribing (contract: SWITCH_FAILED
                // is followed by TRANSPORT:<old>); teardown() has no listener
                // to flush for otherwise.
                LOG_WARNING(TAG_SYS, "switch ble timeout — BLE dropped, %s kept (core=%d, waited %lu ms)",
                            activeTransportKind(), static_cast<int>(xPortGetCoreID()),
                            static_cast<unsigned long>(cfg::BLE_SWITCH_WAIT_LINK_READY_MS));
                bleConnectivity::notifySwitchFailed("ble");
                bleConnectivity::notifyTransport(activeTransportKind());
                bleConnectivity::teardown();
                // BT is down again: lift modem sleep and re-announce PM=0.
                wifiManager::restoreLinkPowerAfterBle();
                rgbLed::onWifiConnected();
                s_pendingSwitch = PendingSwitch::None;
                s_switchBleWaitStartMs = 0;
                return;
            }
            return;
        }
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

void processPendingWifiOp() {
    if (s_activeWifiOp != PendingWifiOp::None) {
        pollActiveWifiOp();
    }
    // Start a newly queued op in the same tick so we do not wait an extra
    // loop() for the next radio step.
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
    // false means "no AP was up" (mode/driver already reconciled) — log it,
    // but still fall through to the BLE restore below: skipping it on a
    // stale-mode disagreement would leave the device with no radio at all.
    if (!wifiManager::stopSoftAp()) {
        LOG_WARNING(TAG_SYS, "SoftAP surface down: no AP to stop (already reconciled)");
    }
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
    power::noteActivity();
    s_apStoppedAtMs = millis();
    if (s_apStoppedAtMs == 0) {
        s_apStoppedAtMs = 1;
    }
}

void processSoftApLifetime() {
    // 1. Reconcile. Belt to beginScan()'s braces: if anything drops the AP radio
    //    behind our back, the surface must follow immediately (no grace — there
    //    is nothing left to flush) or `/status` keeps reporting wifi_ap.
    //    Excluding a pending switch is not an oversight: SWITCH:ble owns the
    //    transport transition (TRANSPORT:ble on LINK_READY, then its own AP
    //    teardown). Reconciling there would inject a spurious TRANSPORT:idle
    //    into the middle of a SWITCHING:ble sequence.
    if (s_activeTransport == ActiveTransport::WifiAp && !wifiManager::isSoftApActive() &&
        !transportSwitchPending()) {
        s_apStopAtMs = 0;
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
        shutdownSoftApSurface(s_apStopReason);
        return;
    }

    // 3. A switch in flight owns the radio; do not race its teardown. The AP
    //    is KEPT through the coexistence window, so its idle deadline must not
    //    quietly expire underneath the switch either: the phone asking to
    //    leave is presence, same as a joined station.
    if (transportSwitchPending()) {
        wifiManager::noteApActivity();
        return;
    }

    // Heap witness while a Wi-Fi transport is active (this function runs
    // every loop tick, so the gate keeps BLE-idle logs quiet): ESP32 Wi-Fi
    // failures from heap exhaustion/fragmentation present as refused
    // associations and dropped sockets — indistinguishable from every other
    // join failure without this line in the serial log the E2E suite already
    // captures. STA is included because the BLE-provisioned handoff leaves BT
    // residue in the heap (esp_bt_mem_release is never called) that only this
    // line makes visible.
    if (s_activeTransport == ActiveTransport::WifiAp ||
        s_activeTransport == ActiveTransport::WifiSta) {
        static uint32_t s_nextHeapLogMs = 0;
        constexpr uint32_t HEAP_LOG_INTERVAL_MS = 30000;
        if (s_nextHeapLogMs == 0 || wifiManager::deadlineReached(millis(), s_nextHeapLogMs)) {
            s_nextHeapLogMs = millis() + HEAP_LOG_INTERVAL_MS;
            if (s_nextHeapLogMs == 0) {
                s_nextHeapLogMs = 1;  // 0 is the "first run" sentinel
            }
            LOG_INFO(TAG_SYS, "heap free=%u min=%u",
                     static_cast<unsigned>(esp_get_free_heap_size()),
                     static_cast<unsigned>(esp_get_minimum_free_heap_size()));
        }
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

// ---------------------------------------------------------------------------
// Public surface (Transport.h). Every entry point below is a named verb over
// the state machine above; the enums themselves never leave this file.
// ---------------------------------------------------------------------------

bool isWifiTransport() { return isWifiTransport(s_activeTransport); }

bool isBleActive() { return s_activeTransport == ActiveTransport::BleActive; }

void promoteIdleToBle(const char* reason) {
    if (s_activeTransport == ActiveTransport::Idle) {
        setActiveTransport(ActiveTransport::BleActive, reason);
    }
}

bool queueConnect(const String& ssid, const String& password) {
    return queueWifiOp(PendingWifiOp::Connect, ssid, password);
}

bool queueHotspot(const String& ssid, const String& password) {
    return queueWifiOp(PendingWifiOp::Hotspot, ssid, password);
}

bool queueStartAp() { return queueWifiOp(PendingWifiOp::StartAp); }

bool queueScan() { return queueWifiOp(PendingWifiOp::ScanWifi); }

bool wifiWorkPendingOrActive() {
    return s_pendingWifiOp != PendingWifiOp::None || s_activeWifiOp != PendingWifiOp::None;
}

// Shared verbatim by the BLE SWITCH:ble arm and the HTTP `POST /bluetooth`
// handler — the two must not drift. The coexistence window (BLE up beside the
// kept Wi-Fi, bounded LINK_READY wait, teardown of the old link on success)
// itself happens in processPendingSwitch() on loop() — no Wi-Fi ops from the
// NimBLE host task, and no HTTP stop from inside the handler answering.
void beginBleSwitch() {
    bleConnectivity::notifySwitching("ble");
    s_pendingSwitch = PendingSwitch::BleWaiting;
    s_switchBleWaitStartMs = 0;  // processPendingSwitch arms it.
}

bool bleSwitchLinkReady() {
    return s_pendingSwitch == PendingSwitch::BleWaiting && bleConnectivity::isLinkReadyEmitted();
}

bool softApSurfaceBusy() {
    return wifiManager::isSoftApActive() || s_apStopAtMs != 0 ||
           !wifiManager::deadlineReached(millis(), s_apStoppedAtMs + cfg::SOFTAP_TEARDOWN_GRACE_MS);
}

}  // namespace transport
