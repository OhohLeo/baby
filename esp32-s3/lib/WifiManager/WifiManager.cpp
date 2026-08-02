#include "WifiManager.h"
#include "Config.h"
#include "Logger.h"

#include <WiFi.h>
#include <Preferences.h>
#include <esp_coexist.h>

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
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BT) failed: %d",
                    static_cast<int>(err));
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

void restoreCoex() {
    if (isLinkUp()) {
        preferWifiCoex();
        return;
    }
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_BALANCE);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BALANCE) failed: %d",
                    static_cast<int>(err));
        return;
    }
    LOG_INFO(TAG_WIFI, "RF coexistence prefer=BALANCE");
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

bool isAsyncBusy() {
    return s_asyncKind != AsyncKind::None;
}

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
        LOG_INFO(TAG_WIFI, "Wi-Fi connected (%s): %s", label,
                 WiFi.localIP().toString().c_str());
        return AsyncPoll::Succeeded;
    }
    if ((millis() - s_connectStartMs) >= cfg::WIFI_CONNECT_TIMEOUT_MS) {
        // Log the driver status so "assoc without DHCP" is diagnosable on-serial
        // (STA_CONNECTED event with status still != WL_CONNECTED).
        LOG_ERROR(TAG_WIFI,
                  "Wi-Fi connection failed (timeout) status=%d ip=%s",
                  static_cast<int>(WiFi.status()),
                  WiFi.localIP().toString().c_str());
        WiFi.disconnect(false, false);
        s_asyncKind = AsyncKind::None;
        return AsyncPoll::Failed;
    }
    return AsyncPoll::InProgress;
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
    bool result = WiFi.softAP(
        cfg::SOFTAP_SSID,
        cfg::SOFTAP_PASSWORD,
        cfg::SOFTAP_CHANNEL,
        0,
        cfg::SOFTAP_MAX_CLIENTS
    );

    if (result) {
        currentMode = WifiMode::AP;
        preferWifiCoex();
        LOG_INFO(TAG_WIFI, "SoftAP started: %s", WiFi.softAPIP().toString().c_str());
        return true;
    }

    LOG_ERROR(TAG_WIFI, "SoftAP start failed");
    return false;
}

void disconnect() {
    cancelAsync();
    if (currentMode == WifiMode::AP) {
        WiFi.softAPdisconnect(true);
    } else {
        WiFi.disconnect(true);
    }
    currentMode = WifiMode::IDLE;
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_BALANCE);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BALANCE) failed: %d",
                    static_cast<int>(err));
    }
    LOG_INFO(TAG_WIFI, "Wi-Fi disconnected");
}

WifiMode getMode() {
    return currentMode;
}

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
        LOG_WARNING(TAG_WIFI,
                    "SCAN_WIFI forcing AP->STA mode (SoftAP will be torn down)");
        currentMode = WifiMode::IDLE;
    }

    s_scanStayAssociated =
        (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) &&
        WiFi.status() == WL_CONNECTED;
    s_modeBeforeScan = currentMode;

    WiFi.mode(WIFI_STA);
    if (s_scanStayAssociated) {
        LOG_INFO(TAG_WIFI, "SCAN_WIFI while associated — scanning without disconnect");
        // Kick async scan immediately.
        const int started = WiFi.scanNetworks(
            true /*async*/, false /*show_hidden*/,
            false /*passive*/, cfg::WIFI_SCAN_ASYNC_MS_PER_CHANNEL);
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
            LOG_WARNING(TAG_WIFI,
                        "SSID contains comma (will split in CSV): %s",
                        ssid.c_str());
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
        LOG_WARNING(TAG_WIFI,
                    "SCAN_WIFI dropped STA association — transport now idle");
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
        const int started = WiFi.scanNetworks(
            true /*async*/, false /*show_hidden*/,
            false /*passive*/, cfg::WIFI_SCAN_ASYNC_MS_PER_CHANNEL);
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

}
