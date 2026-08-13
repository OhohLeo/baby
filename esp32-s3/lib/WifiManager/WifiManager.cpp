#include "WifiManager.h"

#include <Preferences.h>
#include <WiFi.h>
#include <esp_coexist.h>

#include "Config.h"
#include "Logger.h"

static wifiManager::WifiMode currentMode = wifiManager::WifiMode::IDLE;

namespace wifiManager {

// Bias the ESP32-S3 RF arbiter toward Wi-Fi once STA/AP is up. Without this,
// an active BLE central (short conn interval + MTU 512) starves the Wi-Fi
// time slice: association + DHCP still succeed, but ARP/ICMP/HTTP from the
// LAN never get airtime ("Destination Host Unreachable" while STATUS still
// reports wifi_sta). Balance is restored on disconnect().
//
// Modem sleep MUST stay enabled whenever Bluetooth is also on — ESP-IDF aborts
// on WIFI_PS_NONE ("Should enable WiFi modem sleep when both WiFi and
// Bluetooth are enabled"). MIN_MODEM is the lightest legal mode; BLE conn
// interval stretch in bleConnectivity::onWifiUp() gives DHCP the RF window
// that PS_NONE used to try (illegally) to buy.
static void preferWifiCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_WIFI);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(WIFI) failed: %d", static_cast<int>(err));
        return;
    }
    (void)WiFi.setSleep(WIFI_PS_MIN_MODEM);
    LOG_INFO(TAG_WIFI, "RF coexistence prefer=WIFI sleep=MIN_MODEM (BLE+STA)");
}

void preferBleCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_BT);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BT) failed: %d", static_cast<int>(err));
        return;
    }
    LOG_INFO(TAG_WIFI, "RF coexistence prefer=BT (GATT notify window)");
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
    LOG_INFO(TAG_WIFI, "RF coexistence prefer=BALANCE");
}

void restoreCoex() {
    if (isLinkUp()) {
        preferWifiCoex();
        return;
    }
    preferBalanceCoex();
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
        WiFi.disconnect(false, false);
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

    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid.c_str(), password.c_str());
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
        LOG_INFO(TAG_WIFI, "Wi-Fi connected (%s): %s", label, WiFi.localIP().toString().c_str());
        return AsyncPoll::Succeeded;
    }
    if ((millis() - s_connectStartMs) >= cfg::WIFI_CONNECT_TIMEOUT_MS) {
        // Log the driver status so "assoc without DHCP" is diagnosable on-serial
        // (STA_CONNECTED event with status still != WL_CONNECTED).
        LOG_ERROR(TAG_WIFI, "Wi-Fi connection failed (timeout) status=%d ip=%s",
                  static_cast<int>(WiFi.status()), WiFi.localIP().toString().c_str());
        WiFi.disconnect(false, false);
        s_asyncKind = AsyncKind::None;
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
static volatile bool s_apStationEventPending = false;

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

// Runs on the ARDUINO EVENT TASK, not loopTask. It may only set the flag: no
// radio calls, no logging (logger::log parks ~1 KB of arrays on the frame), no
// touching s_apDeadlineMs. tickSoftAp() does all of that on loopTask.
static void onApStationEvent(arduino_event_id_t /*event*/) { s_apStationEventPending = true; }

// arduino-esp32's WiFi.onEvent APPENDS handlers, so registering twice makes
// every station event double-fire. Guarded, and never removed — the handler is
// harmless while no AP is up (tickSoftAp discards the flag in the NoAp arm).
static void ensureApEventsRegistered() {
    static bool s_apEventsRegistered = false;
    if (s_apEventsRegistered) {
        return;
    }
    WiFi.onEvent(onApStationEvent, ARDUINO_EVENT_WIFI_AP_STACONNECTED);
    WiFi.onEvent(onApStationEvent, ARDUINO_EVENT_WIFI_AP_STADISCONNECTED);
    s_apEventsRegistered = true;
}

ApTick tickSoftAp() {
    if (currentMode != WifiMode::AP) {
        s_apDeadlineMs = 0;
        s_apStationEventPending = false;
        return ApTick::NoAp;
    }
    if (s_apStationEventPending) {
        s_apStationEventPending = false;
        // The device-side witness that a client actually associated (the E2E
        // suite asserts on this line instead of probing the AP from adb, which
        // is not the process bound to the AP's network).
        LOG_INFO(TAG_WIFI, "SoftAP stations=%u", static_cast<unsigned>(softApStationCount()));
        noteApActivity();
    }
    if (s_apDeadlineMs == 0) {
        // AP up with no deadline: only reachable if the mode was set outside
        // startSoftAP(). Arm rather than expire instantly.
        noteApActivity();
        return ApTick::Alive;
    }
    return deadlineReached(millis(), s_apDeadlineMs) ? ApTick::Expired : ApTick::Alive;
}

bool stopSoftAp() {
    if (currentMode != WifiMode::AP) {
        return false;
    }
    WiFi.softAPdisconnect(true);
    currentMode = WifiMode::IDLE;
    s_apDeadlineMs = 0;
    s_apStationEventPending = false;
    preferBalanceCoex();
    LOG_INFO(TAG_WIFI, "SoftAP stopped");
    return true;
}

bool startSoftAP() {
    if (isAsyncBusy()) {
        LOG_WARNING(TAG_WIFI, "startSoftAP rejected — async op in flight");
        return false;
    }
    LOG_INFO(TAG_WIFI, "Starting SoftAP: %s", cfg::SOFTAP_SSID);

    WiFi.mode(WIFI_AP);
    // 4th arg is ssid_hidden (0 = broadcast). WPA2 is applied automatically once a
    // passphrase is set; passing an auth-mode enum here would hide the SSID.
    bool result = WiFi.softAP(cfg::SOFTAP_SSID, cfg::SOFTAP_PASSWORD, cfg::SOFTAP_CHANNEL, 0,
                              cfg::SOFTAP_MAX_CLIENTS);

    if (result) {
        currentMode = WifiMode::AP;
        preferWifiCoex();
        ensureApEventsRegistered();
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
        WiFi.disconnect(true);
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

bool saveCredentials(const String& ssid, const String& password) {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_WIFI_NAMESPACE, false)) {
        LOG_ERROR(TAG_WIFI, "Failed to open NVS namespace");
        return false;
    }

    bool ok = prefs.putString(cfg::NVS_WIFI_SSID_KEY, ssid) > 0;
    ok = ok && prefs.putString(cfg::NVS_WIFI_PASS_KEY, password) > 0;
    prefs.end();

    if (ok) {
        LOG_INFO(TAG_WIFI, "Wi-Fi credentials saved to NVS");
    }
    return ok;
}

bool loadCredentials(String& ssid, String& password) {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_WIFI_NAMESPACE, true)) {
        LOG_ERROR(TAG_WIFI, "Failed to open NVS namespace (read-only)");
        return false;
    }

    ssid = prefs.getString(cfg::NVS_WIFI_SSID_KEY, "");
    password = prefs.getString(cfg::NVS_WIFI_PASS_KEY, "");
    prefs.end();

    if (ssid.length() > 0) {
        LOG_INFO(TAG_WIFI, "Wi-Fi credentials loaded from NVS");
        return true;
    }

    return false;
}

bool hasStoredCredentials() {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_WIFI_NAMESPACE, true)) {
        return false;
    }

    String ssid = prefs.getString(cfg::NVS_WIFI_SSID_KEY, "");
    prefs.end();

    return ssid.length() > 0;
}

// RAM cache for GET_PREF / GET /status — avoids opening NVS on every poll.
static bool s_strategyLoaded = false;
static ProvisioningStrategy s_strategy = ProvisioningStrategy::REJOIN_FIRST;

static void ensureStrategyLoaded() {
    if (s_strategyLoaded) {
        return;
    }
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_WIFI_NAMESPACE, true)) {
        s_strategy = ProvisioningStrategy::REJOIN_FIRST;
        s_strategyLoaded = true;
        return;
    }
    String raw = prefs.getString(cfg::NVS_WIFI_STRATEGY_KEY, cfg::WIFI_STRATEGY_REJOIN_FIRST);
    prefs.end();
    s_strategy = (raw == cfg::WIFI_STRATEGY_SCAN_FIRST) ? ProvisioningStrategy::SCAN_FIRST
                                                        : ProvisioningStrategy::REJOIN_FIRST;
    s_strategyLoaded = true;
}

ProvisioningStrategy getProvisioningStrategy() {
    ensureStrategyLoaded();
    return s_strategy;
}

bool setProvisioningStrategy(const String& value) {
    if (value != cfg::WIFI_STRATEGY_REJOIN_FIRST && value != cfg::WIFI_STRATEGY_SCAN_FIRST) {
        LOG_WARNING(TAG_WIFI, "Rejected unknown provisioning_strategy: %s", value.c_str());
        return false;
    }
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_WIFI_NAMESPACE, false)) {
        LOG_ERROR(TAG_WIFI, "Failed to open NVS namespace for strategy write");
        return false;
    }
    bool ok = prefs.putString(cfg::NVS_WIFI_STRATEGY_KEY, value) > 0;
    prefs.end();
    if (ok) {
        s_strategy = (value == cfg::WIFI_STRATEGY_SCAN_FIRST) ? ProvisioningStrategy::SCAN_FIRST
                                                              : ProvisioningStrategy::REJOIN_FIRST;
        s_strategyLoaded = true;
        LOG_INFO(TAG_WIFI, "provisioning_strategy saved: %s", value.c_str());
    }
    return ok;
}

const char* provisioningStrategyString() {
    return getProvisioningStrategy() == ProvisioningStrategy::SCAN_FIRST
               ? cfg::WIFI_STRATEGY_SCAN_FIRST
               : cfg::WIFI_STRATEGY_REJOIN_FIRST;
}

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

    // 2nd arg `false` keeps NVS credentials so a subsequent reconnect can
    // still see the stored SSID/pass.
    WiFi.disconnect(false, false);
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
