#include "WifiManager.h"

#include <WiFi.h>
#include <esp_coexist.h>
#include <esp_wifi.h>

#include "Config.h"
#include "Logger.h"

static wifiManager::WifiMode currentMode = wifiManager::WifiMode::IDLE;

namespace wifiManager {

// HISTORY / TRUTH ON ESP32-S3: these prefer*Coex() helpers were written to
// bias the RF arbiter via esp_coex_preference_set(). Disassembly of the
// framework's libcoexist.a (S3 build) shows coex_preference_set is a STUB —
// `movi a2, 0; retw` — it returns ESP_OK and does nothing; the preference API
// is only real on the original ESP32. The mitigations that actually work on
// this chip are (a) the BLE conn-interval stretch in
// bleConnectivity::onWifiUp() giving DHCP its RF window, and (b) modem-sleep
// management below. The stub calls are kept for the (unlikely) case of a
// future framework wiring them up, but the log lines must not claim the
// arbiter moved.
//
// Modem sleep MUST stay enabled whenever Bluetooth is also on — ESP-IDF aborts
// on WIFI_PS_NONE ("Should enable WiFi modem sleep when both WiFi and
// Bluetooth are enabled"). MIN_MODEM is the lightest legal mode.
static void preferWifiCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_WIFI);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(WIFI) failed: %d", static_cast<int>(err));
        return;
    }
    (void)WiFi.setSleep(WIFI_PS_MIN_MODEM);
    LOG_INFO(TAG_WIFI, "coex prefer=WIFI requested (no-op on S3) sleep=MIN_MODEM (BLE+STA)");
}

void preferBleCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_BT);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BT) failed: %d", static_cast<int>(err));
        return;
    }
    LOG_INFO(TAG_WIFI, "coex prefer=BT requested (no-op on S3, GATT notify window)");
}

bool isLinkUp() {
    if (currentMode == WifiMode::AP) {
        return true;
    }
    if (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) {
        return WiFi.status() == WL_CONNECTED;
    }
    return false;
}

// Shared by restoreCoex(), stopSoftAp() and disconnect() — three teardown
// paths that all have to hand the arbiter back to BALANCE.
static void preferBalanceCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_BALANCE);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BALANCE) failed: %d", static_cast<int>(err));
        return;
    }
    LOG_INFO(TAG_WIFI, "coex prefer=BALANCE requested (no-op on S3)");
}

void restoreCoex() {
    if (isLinkUp()) {
        preferWifiCoex();
        return;
    }
    preferBalanceCoex();
}

// MIN_MODEM was only ever mandated by Bluetooth being enabled alongside Wi-Fi.
// Once BLE is torn down (the exclusivity invariant) leaving the AP under modem
// sleep for its whole life is pure latency/jitter on every TCP exchange — the
// app's 4 s status-poll budget notices. See the header for the legality rule.
void disablePowerSave() {
    // Sample the DRIVER's state before anything mutates it — the transition
    // log below is the serial witness that power save was actually lifted,
    // and sampling after WiFi.setSleep (which reaches the driver in STA
    // mode) made it read NONE and stay silent (hardware-observed).
    wifi_ps_type_t prev = WIFI_PS_NONE;
    (void)esp_wifi_get_ps(&prev);
    // Keep the Arduino wrapper's sticky _sleepEnabled consistent for later
    // STA transitions — but do NOT trust it: setSleep only reaches the
    // driver when the STA bit is set (no-op in AP-only mode), and getSleep
    // reads that same sticky static, so it cannot serve as an idempotence
    // guard either.
    (void)WiFi.setSleep(WIFI_PS_NONE);
    // The call that actually lands. In AP-only mode the AP interface never
    // modem-sleeps anyway, so the real payoff is STA/HOTSPOT plus making the
    // per-photo-GET re-assert hook honest instead of silently latched.
    // Legality (BT controller down) is the CALLER's guarantee — see the
    // header.
    const esp_err_t err = esp_wifi_set_ps(WIFI_PS_NONE);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_wifi_set_ps(WIFI_PS_NONE) failed: %d", static_cast<int>(err));
        return;
    }
    // Read the driver back: ESP_OK only witnesses "the call was legal", not
    // "the driver is in PS_NONE" (hardware-observed jitter with a clean
    // ESP_OK on the BLE→STA handoff path).
    wifi_ps_type_t now = WIFI_PS_NONE;
    (void)esp_wifi_get_ps(&now);
    if (now != WIFI_PS_NONE) {
        LOG_WARNING(TAG_WIFI, "power save still ps=%d after WIFI_PS_NONE", static_cast<int>(now));
        return;
    }
    // Log only on an actual transition: the photo-transfer hook re-asserts
    // this on every GET /photos/{id}, and a per-download line would drown
    // the feed.
    if (prev != WIFI_PS_NONE) {
        LOG_INFO(TAG_WIFI, "WiFi power save disabled (BLE down, ps=%d)", static_cast<int>(now));
    }
}

// The STA in the BLE-provisioned path ASSOCIATES under MIN_MODEM (mandatory
// while the BT controller is up) and announces PM=0 to the AP only via the
// single null-data frame that disablePowerSave() triggers — emitted at the
// tail of the coex-degraded BLE-teardown window. An AP that misses that frame
// keeps the STA in its power-save table and serves it at DTIM pace only:
// hardware-observed 60–1700 ms ping RTT at 0 % loss. Toggling the driver
// through MIN_MODEM and back forces a fresh PM announcement now that the
// radio is clean. Same legality rule as disablePowerSave(): BT must be down.
void reassertLinkPowerState() {
    if (WiFi.status() != WL_CONNECTED) {
        return;  // No association to (re-)announce anything on.
    }
    (void)esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
    // Keeps the Arduino sticky _sleepEnabled at NONE for later transitions,
    // then lands the driver call that emits the PM=0 null-data frame.
    disablePowerSave();
    LOG_INFO(TAG_WIFI, "PM=0 re-announced to AP (post BLE teardown)");
}

// ---------------------------------------------------------------------------
// Async connect / scan state
// ---------------------------------------------------------------------------

enum class AsyncKind : uint8_t { None, Connect, ScanSettle, ScanRunning };

static AsyncKind s_asyncKind = AsyncKind::None;
static WifiMode s_connectResultMode = WifiMode::STA;
static uint32_t s_connectStartMs = 0;
static uint32_t s_scanSettleUntilMs = 0;
static bool s_scanStayAssociated = false;
static WifiMode s_modeBeforeScan = WifiMode::IDLE;

bool isAsyncBusy() { return s_asyncKind != AsyncKind::None; }

void cancelAsync() {
    if (s_asyncKind == AsyncKind::None) {
        return;
    }
    LOG_INFO(TAG_WIFI, "Cancelling in-flight async Wi-Fi op");
    if (s_asyncKind == AsyncKind::ScanRunning || s_asyncKind == AsyncKind::ScanSettle) {
        WiFi.scanDelete();
    }
    if (s_asyncKind == AsyncKind::Connect) {
        // eraseap=true everywhere we disconnect: with WiFi.persistent(false)
        // the driver no longer writes credentials, so the erase is
        // belt-and-braces to scrub any record a pre-no-memory firmware left in
        // nvs.net80211 on a device flashed over the old build.
        WiFi.disconnect(false, true);
        // beginConnect biased the arbiter with preferWifiCoex before
        // WiFi.begin; the session continues over BLE, so hand the radio back.
        // Connect arm only — scans set no persistent bias, and forcing BALANCE
        // on a scan-cancel while associated would drop a live STA's
        // PREFER_WIFI.
        preferBalanceCoex();
    }
    s_asyncKind = AsyncKind::None;
}

bool beginConnect(const String& ssid, const String& password, WifiMode resultMode) {
    if (ssid.length() == 0 || isAsyncBusy()) {
        return false;
    }
    if (resultMode != WifiMode::STA && resultMode != WifiMode::HOTSPOT) {
        return false;
    }
    const char* label = (resultMode == WifiMode::HOTSPOT) ? "HOTSPOT" : "STA";
    LOG_INFO(TAG_WIFI, "Connecting to %s: %s (async)", label, ssid.c_str());

    // Prefer Wi-Fi *before* WiFi.begin: under a live BLE GATT session the
    // default arbiter starves DHCP after STA_CONNECTED (assoc succeeds, no
    // IP, then our timeout tears the link down with ASSOC_LEAVE).
    preferWifiCoex();

    // Never let the driver copy these credentials into nvs.net80211: nothing
    // about a connection survives a power cycle, and every bring-up carries
    // its own SSID/password from the request that asked for it.
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid.c_str(), password.c_str());
    // No driver-initiated reconnects: a dropped link is reported and stays
    // down until the app asks again. (The driver still retries ONCE on the
    // first failed association regardless of this flag — that single retry
    // lands inside our own WIFI_CONNECT_TIMEOUT_MS window, so the UI still
    // sees one piloted attempt with one terminal outcome.)
    WiFi.setAutoReconnect(false);
    s_connectResultMode = resultMode;
    s_connectStartMs = millis();
    s_asyncKind = AsyncKind::Connect;
    return true;
}

AsyncPoll pollConnect() {
    if (s_asyncKind != AsyncKind::Connect) {
        return AsyncPoll::Idle;
    }
    if (WiFi.status() == WL_CONNECTED) {
        currentMode = s_connectResultMode;
        preferWifiCoex();
        s_asyncKind = AsyncKind::None;
        const char* label = (currentMode == WifiMode::HOTSPOT) ? "HOTSPOT" : "STA";
        // assoc/RSSI/channel/PHY in the success line: the bench (and any
        // slow-join report) reads link quality straight off the serial log.
        // The PHY flags name what the AP negotiated — an "b" - only or
        // non-"n" association caps throughput regardless of RSSI.
        wifi_ap_record_t ap{};
        const bool haveAp = (esp_wifi_sta_get_ap_info(&ap) == ESP_OK);
        LOG_INFO(TAG_WIFI,
                 "Wi-Fi connected (%s): %s (assoc %lu ms, RSSI %d dBm, channel %d, phy=%s%s%s)",
                 label, WiFi.localIP().toString().c_str(),
                 static_cast<unsigned long>(millis() - s_connectStartMs),
                 static_cast<int>(WiFi.RSSI()), static_cast<int>(WiFi.channel()),
                 (haveAp && ap.phy_11b) ? "b" : "", (haveAp && ap.phy_11g) ? "g" : "",
                 (haveAp && ap.phy_11n) ? "n" : "");
        return AsyncPoll::Succeeded;
    }
    if ((millis() - s_connectStartMs) >= cfg::WIFI_CONNECT_TIMEOUT_MS) {
        // Log the driver status so "assoc without DHCP" is diagnosable on-serial
        // (STA_CONNECTED event with status still != WL_CONNECTED).
        LOG_ERROR(TAG_WIFI, "Wi-Fi connection failed (timeout) status=%d ip=%s",
                  static_cast<int>(WiFi.status()), WiFi.localIP().toString().c_str());
        WiFi.disconnect(false, true);
        s_asyncKind = AsyncKind::None;
        // The attempt is over and the session continues over BLE: without
        // this, beginConnect's PREFER_WIFI outlives the failed attempt and
        // the follow-on BLE-only session runs Wi-Fi-biased (dropped Status
        // notifies under load).
        preferBalanceCoex();
        return AsyncPoll::Failed;
    }
    return AsyncPoll::InProgress;
}

// ---------------------------------------------------------------------------
// SoftAP lifecycle (see the header). The AP outlives the BLE link that raised
// it, so it needs its own inactivity deadline.
// ---------------------------------------------------------------------------

// 0 = no deadline armed. Written from loop()/HTTP handlers (Core 0) only.
static uint32_t s_apDeadlineMs = 0;
// Set from the arduino event task, consumed in tickSoftAp() on loopTask.
// Connect and disconnect are SEPARATE flags: collapsing them into one made the
// two indistinguishable, so a departing client refreshed the idle deadline
// exactly like an arriving one, and a flapping association left no usable
// trace. The aid is captured so the serial log can say WHICH association the
// event was about (this IDF's disconnect event carries no reason code).
static volatile bool s_apStaConnectedPending = false;
static volatile bool s_apStaDisconnectedPending = false;
static volatile uint8_t s_apStaConnectedAid = 0;
static volatile uint8_t s_apStaDisconnectedAid = 0;

bool deadlineReached(uint32_t nowMs, uint32_t deadlineMs) {
    // Signed difference, not `now > deadline`: millis() wraps every ~49.7 days
    // and the naive comparison flips to "not reached" for the whole window
    // spanning the wrap.
    return static_cast<int32_t>(nowMs - deadlineMs) >= 0;
}

bool isSoftApActive() {
    // Deliberately our own mode, not the driver's: a code path that drops the
    // radio behind our back (the pre-refusal beginScan() did exactly that) must
    // leave the two disagreeing so the owner can reconcile /status instead of
    // reporting an AP that no longer exists.
    return currentMode == WifiMode::AP;
}

uint8_t softApStationCount() {
    return (currentMode == WifiMode::AP) ? WiFi.softAPgetStationNum() : 0;
}

void noteApActivity() {
    if (currentMode != WifiMode::AP) {
        return;
    }
    s_apDeadlineMs = millis() + cfg::SOFTAP_IDLE_TIMEOUT_MS;
    // 0 is the "no deadline armed" sentinel; the sum lands on it once per
    // millis() wrap. Nudging by 1 ms is cheaper than a second state flag.
    if (s_apDeadlineMs == 0) {
        s_apDeadlineMs = 1;
    }
}

// Run on the ARDUINO EVENT TASK, not loopTask. They may only set flags: no
// radio calls, no logging (logger::log parks ~1 KB of arrays on the frame), no
// touching s_apDeadlineMs. tickSoftAp() does all of that on loopTask.
static void onApStaConnected(arduino_event_id_t /*event*/, arduino_event_info_t info) {
    s_apStaConnectedAid = info.wifi_ap_staconnected.aid;
    s_apStaConnectedPending = true;
}
static void onApStaDisconnected(arduino_event_id_t /*event*/, arduino_event_info_t info) {
    s_apStaDisconnectedAid = info.wifi_ap_stadisconnected.aid;
    s_apStaDisconnectedPending = true;
}

// arduino-esp32's WiFi.onEvent APPENDS handlers, so registering twice makes
// every station event double-fire. Guarded, and never removed — the handlers
// are harmless while no AP is up (tickSoftAp discards the flags in the NoAp
// arm).
static void ensureApEventsRegistered() {
    static bool s_apEventsRegistered = false;
    if (s_apEventsRegistered) {
        return;
    }
    WiFi.onEvent(onApStaConnected, ARDUINO_EVENT_WIFI_AP_STACONNECTED);
    WiFi.onEvent(onApStaDisconnected, ARDUINO_EVENT_WIFI_AP_STADISCONNECTED);
    s_apEventsRegistered = true;
}

ApTick tickSoftAp() {
    if (currentMode != WifiMode::AP) {
        s_apDeadlineMs = 0;
        s_apStaConnectedPending = false;
        s_apStaDisconnectedPending = false;
        return ApTick::NoAp;
    }
    if (s_apStaConnectedPending) {
        s_apStaConnectedPending = false;
        LOG_INFO(TAG_WIFI, "SoftAP station connected aid=%u",
                 static_cast<unsigned>(s_apStaConnectedAid));
        // The device-side witness that a client actually associated (the E2E
        // suite asserts on this line instead of probing the AP from adb, which
        // is not the process bound to the AP's network).
        LOG_INFO(TAG_WIFI, "SoftAP stations=%u", static_cast<unsigned>(softApStationCount()));
        // Only an ARRIVING client is presence — see the disconnect arm below.
        noteApActivity();
    }
    if (s_apStaDisconnectedPending) {
        s_apStaDisconnectedPending = false;
        LOG_INFO(TAG_WIFI, "SoftAP station left aid=%u",
                 static_cast<unsigned>(s_apStaDisconnectedAid));
        LOG_INFO(TAG_WIFI, "SoftAP stations=%u", static_cast<unsigned>(softApStationCount()));
        // Deliberately NO noteApActivity(): a departing client is not
        // presence. Refreshing the deadline here handed every disconnect a
        // fresh SOFTAP_IDLE_TIMEOUT_MS, so an abandoned AP took two idle
        // windows to expire instead of one.
    }
    if (s_apDeadlineMs == 0) {
        // AP up with no deadline: only reachable if the mode was set outside
        // startSoftAP(). Arm rather than expire instantly.
        noteApActivity();
        return ApTick::Alive;
    }
    return deadlineReached(millis(), s_apDeadlineMs) ? ApTick::Expired : ApTick::Alive;
}

// Undo disablePowerSave() while the driver is still alive — the ONE legal way
// to bring Bluetooth (back) up beside a live Wi-Fi transport, and what every
// Wi-Fi teardown runs first. The power-save mode is not a per-init setting:
// esp_wifi_set_ps() writes a static inside the Wi-Fi library that
// esp_wifi_deinit() does not reset, and the Arduino WIFI_OFF path deinits the
// driver. So a STA that ran at PS_NONE (legal: BT was down) leaves PS_NONE
// behind for the NEXT bring-up, and a bring-up beside an advertising NimBLE
// then aborts in wifi_hw_start → coex_update_lpclk_interval →
// coex_core_disable (hardware-observed 2026-08-22 on the old revert ladder;
// the "Should enable WiFi modem sleep when both WiFi and Bluetooth are
// enabled" rule). The Arduino sticky _sleepEnabled is only re-applied on
// STA_START, which is after the hardware start that aborts, and WiFi.setSleep
// never reaches the driver in AP-only mode — so the driver itself must be put
// back at MIN_MODEM here. Legal in every state; no-op when the driver is not
// initialised.
void enableModemSleepForBle() {
    wifi_ps_type_t prev = WIFI_PS_MIN_MODEM;
    if (esp_wifi_get_ps(&prev) != ESP_OK) {
        return;  // driver not initialised — nothing retained to undo
    }
    (void)WiFi.setSleep(WIFI_PS_MIN_MODEM);  // sticky wrapper state too
    const esp_err_t err = esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_wifi_set_ps(MIN_MODEM) before teardown failed: %d",
                    static_cast<int>(err));
        return;
    }
    if (prev == WIFI_PS_NONE) {
        LOG_INFO(TAG_WIFI, "modem sleep re-enabled for BLE (ps=%d -> %d)", static_cast<int>(prev),
                 static_cast<int>(WIFI_PS_MIN_MODEM));
    }
}

// Mirror of enableModemSleepForBle(): once Bluetooth is fully deinited again
// (a SWITCH:ble that timed out beside a kept Wi-Fi link), lift modem sleep
// and, on a STA, re-announce PM=0 to the AP. Same legality rule as
// disablePowerSave(): BT must be down.
void restoreLinkPowerAfterBle() {
    disablePowerSave();
    if (currentMode == WifiMode::STA) {
        reassertLinkPowerState();
    }
}

bool stopSoftAp() {
    if (currentMode != WifiMode::AP) {
        return false;
    }
    enableModemSleepForBle();
    WiFi.softAPdisconnect(true);
    currentMode = WifiMode::IDLE;
    s_apDeadlineMs = 0;
    s_apStaConnectedPending = false;
    s_apStaDisconnectedPending = false;
    preferBalanceCoex();
    LOG_INFO(TAG_WIFI, "SoftAP stopped");
    return true;
}

bool startSoftAP(uint8_t channelOverride) {
    if (isAsyncBusy()) {
        LOG_WARNING(TAG_WIFI, "startSoftAP rejected — async op in flight");
        return false;
    }
    const uint8_t channel = (channelOverride != 0) ? channelOverride : cfg::SOFTAP_CHANNEL;
    LOG_INFO(TAG_WIFI, "Starting SoftAP: %s (channel %u)", cfg::SOFTAP_SSID,
             static_cast<unsigned int>(channel));

    WiFi.persistent(false);  // same no-memory guard as beginConnect()
    WiFi.mode(WIFI_AP);
    // 4th arg is ssid_hidden (0 = broadcast). WPA2 is applied automatically once a
    // passphrase is set; passing an auth-mode enum here would hide the SSID.
    bool result =
        WiFi.softAP(cfg::SOFTAP_SSID, cfg::SOFTAP_PASSWORD, channel, 0, cfg::SOFTAP_MAX_CLIENTS);

    if (result) {
        currentMode = WifiMode::AP;
        preferWifiCoex();
        ensureApEventsRegistered();
        // A station that vanishes without deauthing (battery pull, walked out
        // of range, Android releasing a specifier network uncleanly) otherwise
        // sits in the driver's table for the IDF default of 300 s — and with
        // SOFTAP_MAX_CLIENTS=1 that ghost BLOCKS the real re-join while also
        // deferring the AP idle deadline ("station is presence"). 60 s frees
        // the slot long before the idle window closes.
        const esp_err_t inactiveErr =
            esp_wifi_set_inactive_time(WIFI_IF_AP, cfg::SOFTAP_STA_INACTIVE_TIMEOUT_S);
        if (inactiveErr != ESP_OK) {
            LOG_WARNING(TAG_WIFI, "esp_wifi_set_inactive_time failed: %d",
                        static_cast<int>(inactiveErr));
        }
        noteApActivity();  // must follow the mode assignment — it no-ops otherwise
        LOG_INFO(TAG_WIFI, "SoftAP started: %s", WiFi.softAPIP().toString().c_str());
        return true;
    }

    LOG_ERROR(TAG_WIFI, "SoftAP start failed");
    return false;
}

void disconnect() {
    cancelAsync();
    // stopSoftAp() owns the AP branch (radio down, mode, deadline, coex) so the
    // two teardown entry points cannot drift apart. It returns false when no AP
    // was up, which is the STA/HOTSPOT branch below.
    if (!stopSoftAp()) {
        enableModemSleepForBle();
        WiFi.disconnect(true, true);
        currentMode = WifiMode::IDLE;
        preferBalanceCoex();
    }
    LOG_INFO(TAG_WIFI, "Wi-Fi disconnected");
}

WifiMode getMode() { return currentMode; }

const char* transportKind() {
    switch (currentMode) {
        case WifiMode::STA:
            return "wifi_sta";
        case WifiMode::AP:
            return "wifi_ap";
        case WifiMode::HOTSPOT:
            return "wifi_hotspot";
        case WifiMode::IDLE:
        default:
            return "idle";
    }
}

String getIPAddress() {
    if (currentMode == WifiMode::AP) {
        return WiFi.softAPIP().toString();
    }
    return WiFi.localIP().toString();
}

int getRSSI() {
    if (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) {
        return WiFi.RSSI();
    }
    return 0;
}

String getSSID() {
    if (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) {
        return WiFi.SSID();
    }
    return "";
}

// NO CREDENTIAL STORAGE, DELIBERATELY.
//
// SOLE EXCEPTION: /config.json on the SD card is a diagnostic-only opt-in
// override (lib/BootConfig) — its credentials are read per-boot from SD,
// never written to NVS, and WiFi.persistent(false) stays enforced. Absent
// file, this invariant holds verbatim.
//
// `saveCredentials` / `loadCredentials` / `hasStoredCredentials` used to live
// here, backed by the `ssid` / `password` keys of the `wifi_creds` namespace.
// They are gone: nothing about a connection survives a power cycle, so every
// session has to establish one for real rather than replay a cached one — which
// is what stale credentials were quietly doing (a wrong password re-tried on
// every boot reads as a flaky radio, not as bad credentials).
//
// Every Wi-Fi bring-up therefore takes its SSID and password from the request
// that asked for it — `CONNECT:` and `HOTSPOT:` carry them, and both already
// passed them straight to `beginConnect()`; NVS was only ever written
// afterwards. `START_AP` needs none. The `provisioning_strategy` preference
// that shared the namespace is gone with them: with no stored network there is
// nothing for a strategy to choose between.

bool beginScan() {
    if (isAsyncBusy()) {
        return false;
    }
    if (currentMode == WifiMode::AP) {
        // This used to force AP->STA, which killed the radio via WiFi.mode()
        // while httpServer/mDNS stayed up and the owner's active transport
        // stayed at wifi_ap — /status then reported mode:"IDLE" alongside
        // current_transport:"wifi_ap", and the phone's only route in was gone
        // with nothing logged about it. Refuse instead: the caller degrades
        // gracefully (startQueuedWifiOp → finishScanNotify(0) → empty
        // `NETWORKS:`, which the app reads as zero networks).
        LOG_WARNING(TAG_WIFI, "SCAN_WIFI refused — SoftAP is up (stop it first)");
        return false;
    }

    s_scanStayAssociated = (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) &&
                           WiFi.status() == WL_CONNECTED;
    s_modeBeforeScan = currentMode;

    WiFi.mode(WIFI_STA);
    if (s_scanStayAssociated) {
        LOG_INFO(TAG_WIFI, "SCAN_WIFI while associated — scanning without disconnect");
        // Kick async scan immediately.
        const int started =
            WiFi.scanNetworks(true /*async*/, false /*show_hidden*/, false /*passive*/,
                              cfg::WIFI_SCAN_ASYNC_MS_PER_CHANNEL);
        if (started != WIFI_SCAN_RUNNING && started < 0) {
            LOG_WARNING(TAG_WIFI, "Wi-Fi async scan failed to start (n=%d)", started);
            return false;
        }
        s_asyncKind = AsyncKind::ScanRunning;
        return true;
    }

    WiFi.disconnect(false, true);
    if (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) {
        currentMode = WifiMode::IDLE;
    }
    // Non-blocking settle before the actual scan kickoff. After a failed
    // CONNECT (ASSOC_LEAVE) the radio needs more than one beacon interval
    // before scanNetworks is reliable — 100 ms yielded WIFI_SCAN_FAILED (-2).
    s_scanSettleUntilMs = millis() + 400;
    s_asyncKind = AsyncKind::ScanSettle;
    LOG_INFO(TAG_WIFI, "SCAN_WIFI settling before async scan");
    return true;
}

// Harvest driver results into out[] (dedupe + RSSI insert-sort). Caller must
// call WiFi.scanDelete() afterwards.
static size_t harvestScanResults(String* out, size_t maxCount, int n) {
    if (out == nullptr || maxCount == 0 || n <= 0) {
        return 0;
    }
    if (maxCount > cfg::WIFI_SCAN_MAX_NETWORKS) {
        maxCount = cfg::WIFI_SCAN_MAX_NETWORKS;
    }
    long rssiArr[cfg::WIFI_SCAN_MAX_NETWORKS];
    size_t written = 0;
    for (int i = 0; i < n && written < maxCount; ++i) {
        String ssid = WiFi.SSID(i);
        if (ssid.length() == 0) {
            continue;
        }
        if (ssid.indexOf(',') >= 0) {
            LOG_WARNING(TAG_WIFI, "SSID contains comma (will split in CSV): %s", ssid.c_str());
        }
        bool dup = false;
        for (size_t k = 0; k < written; ++k) {
            if (out[k] == ssid) {
                dup = true;
                break;
            }
        }
        if (dup) {
            continue;
        }
        long rssi = WiFi.RSSI(i);
        size_t pos = written;
        while (pos > 0 && rssiArr[pos - 1] < rssi) {
            if (pos < maxCount) {
                out[pos] = out[pos - 1];
                rssiArr[pos] = rssiArr[pos - 1];
            }
            --pos;
        }
        out[pos] = ssid;
        rssiArr[pos] = rssi;
        ++written;
    }
    return written;
}

static void restoreModeAfterScan() {
    if (!s_scanStayAssociated) {
        return;
    }
    if (WiFi.status() == WL_CONNECTED) {
        currentMode = s_modeBeforeScan;
    } else {
        currentMode = WifiMode::IDLE;
        LOG_WARNING(TAG_WIFI, "SCAN_WIFI dropped STA association — transport now idle");
    }
}

AsyncPoll pollScan(String* out, size_t maxCount, size_t* written) {
    if (written != nullptr) {
        *written = 0;
    }
    if (s_asyncKind == AsyncKind::ScanSettle) {
        if (static_cast<int32_t>(millis() - s_scanSettleUntilMs) < 0) {
            return AsyncPoll::InProgress;
        }
        const int started =
            WiFi.scanNetworks(true /*async*/, false /*show_hidden*/, false /*passive*/,
                              cfg::WIFI_SCAN_ASYNC_MS_PER_CHANNEL);
        if (started != WIFI_SCAN_RUNNING && started < 0) {
            LOG_WARNING(TAG_WIFI, "Wi-Fi async scan failed to start (n=%d)", started);
            s_asyncKind = AsyncKind::None;
            return AsyncPoll::Failed;
        }
        s_asyncKind = AsyncKind::ScanRunning;
        return AsyncPoll::InProgress;
    }

    if (s_asyncKind != AsyncKind::ScanRunning) {
        return AsyncPoll::Idle;
    }

    const int n = WiFi.scanComplete();
    if (n == WIFI_SCAN_RUNNING) {
        return AsyncPoll::InProgress;
    }

    s_asyncKind = AsyncKind::None;
    if (n < 0) {
        LOG_WARNING(TAG_WIFI, "Wi-Fi scan failed (n=%d)", n);
        WiFi.scanDelete();
        restoreModeAfterScan();
        return AsyncPoll::Failed;
    }

    size_t count = harvestScanResults(out, maxCount, n);
    if (written != nullptr) {
        *written = count;
    }
    WiFi.scanDelete();
    restoreModeAfterScan();
    return AsyncPoll::Succeeded;
}

String buildNetworksCsv(const String* ssids, size_t count, size_t maxBytes) {
    String out;
    if (ssids == nullptr || count == 0) {
        return out;
    }
    for (size_t i = 0; i < count; ++i) {
        const String& s = ssids[i];
        size_t add = (out.length() == 0 ? 0 : 1) + s.length();
        if (out.length() + add > maxBytes) {
            break;
        }
        if (out.length() > 0) {
            out += ',';
        }
        out += s;
    }
    return out;
}

}  // namespace wifiManager
