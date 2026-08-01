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
static void preferWifiCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_WIFI);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(WIFI) failed: %d", static_cast<int>(err));
        return;
    }
    // Reinforce modem-sleep (Arduino S3 default is already MIN_MODEM, but a
    // prior WIFI_PS_NONE leaves coexistence in a bad state). Ignore the
    // boolean: setSleep returns false when the value is already set.
    (void)WiFi.setSleep(WIFI_PS_MIN_MODEM);
    LOG_INFO(TAG_WIFI, "RF coexistence prefer=WIFI (BLE+STA reachable)");
}

// Shared station-mode connect used by both STA provisioning and hotspot mode:
// the Wi-Fi flow is identical, only the resulting mode label differs.
static bool connectStation(const String& ssid, const String& password, WifiMode resultMode) {
    const char* label = (resultMode == WifiMode::HOTSPOT) ? "HOTSPOT" : "STA";
    LOG_INFO(TAG_WIFI, "Connecting to %s: %s", label, ssid.c_str());

    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid.c_str(), password.c_str());

    uint32_t startMs = millis();
    while (WiFi.status() != WL_CONNECTED && (millis() - startMs) < cfg::WIFI_CONNECT_TIMEOUT_MS) {
        delay(100);
    }

    if (WiFi.status() == WL_CONNECTED) {
        currentMode = resultMode;
        preferWifiCoex();
        LOG_INFO(TAG_WIFI, "Wi-Fi connected (%s): %s", label, WiFi.localIP().toString().c_str());
        return true;
    }

    LOG_ERROR(TAG_WIFI, "Wi-Fi connection failed (timeout)");
    return false;
}

bool connectSTA(const String& ssid, const String& password) {
    return connectStation(ssid, password, WifiMode::STA);
}

bool startSoftAP() {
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

bool connectHotspot(const String& ssid, const String& password) {
    return connectStation(ssid, password, WifiMode::HOTSPOT);
}

void disconnect() {
    if (currentMode == WifiMode::AP) {
        WiFi.softAPdisconnect(true);
    } else {
        WiFi.disconnect(true);
    }
    currentMode = WifiMode::IDLE;
    // Hand RF priority back to the arbiter's default once Wi-Fi is down.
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

bool autoReconnect() {
    String ssid, password;
    if (!loadCredentials(ssid, password)) {
        LOG_INFO(TAG_WIFI, "No stored credentials for auto-reconnect");
        return false;
    }
    
    LOG_INFO(TAG_WIFI, "Auto-reconnecting to: %s", ssid.c_str());
    return connectSTA(ssid, password);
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

size_t scanNetworks(String* out, size_t maxCount) {
    if (out == nullptr || maxCount == 0) {
        return 0;
    }
    // The parallel RSSI buffer below is sized to `WIFI_SCAN_MAX_NETWORKS`, so
    // defensively cap `maxCount` to the same bound. The contract pins the
    // caller's array (handleBleCommand's `SCAN_WIFI` case) to exactly
    // `WIFI_SCAN_MAX_NETWORKS == 20`; an over-large request would otherwise
    // overflow the parallel RSSI stack array.
    if (maxCount > cfg::WIFI_SCAN_MAX_NETWORKS) {
        maxCount = cfg::WIFI_SCAN_MAX_NETWORKS;
    }

    // Mode caveat (§1 / contracts): SCAN_WIFI forces WIFI_STA, which tears the
    // SoftAP down if it is up. Log a WARNING naming the transition BEFORE
    // flipping the mode so a mid-session SCAN_WIFI does not look like a
    // spontaneous AP loss.
    if (currentMode == WifiMode::AP) {
        LOG_WARNING(TAG_WIFI,
                    "SCAN_WIFI forcing AP->STA mode (SoftAP will be torn down)");
        // SoftAP is about to be torn down — sync currentMode so STATUS /
        // GET /status do not keep reporting wifi_ap after the radio flip.
        currentMode = WifiMode::IDLE;
    }

    // If STA/HOTSPOT is already associated, scan in place. Calling
    // WiFi.disconnect() here is WIFI_REASON_ASSOC_LEAVE (8): it drops the
    // LAN path the app just provisioned, fetchHealth fails, WifiSetup
    // auto-rescans, and the loop repeats. Only disconnect when we are not
    // currently joined (idle / after SoftAP teardown).
    const bool stayAssociated =
        (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) &&
        WiFi.status() == WL_CONNECTED;
    const WifiMode modeBeforeScan = currentMode;

    WiFi.mode(WIFI_STA);
    if (stayAssociated) {
        LOG_INFO(TAG_WIFI, "SCAN_WIFI while associated — scanning without disconnect");
    } else {
        // 2nd arg `false` keeps NVS credentials so a subsequent autoReconnect()
        // can still see the stored SSID/pass (mirrors the NVS round-trip in
        // saveCredentials / loadCredentials).
        WiFi.disconnect(false, false);
        delay(100);  // settle the mode switch before the scan
        // We deliberately left any prior association — STATUS must not keep
        // reporting wifi_sta / wifi_hotspot until CONNECT succeeds again.
        if (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) {
            currentMode = WifiMode::IDLE;
        }
    }

    int n = WiFi.scanNetworks(
        false /*async*/, false /*show_hidden*/,
        false /*passive*/, cfg::WIFI_SCAN_MS_PER_CHANNEL);

    // Parallel RSSI buffer for the strongest-RSSI-first insertion sort
    // (§4.2 step 6). Arduino-ESP32's `WiFi.scanNetworks` returns results in
    // scan/channel order, NOT RSSI-sorted, so we must capture each candidate's
    // RSSI here (before `WiFi.scanDelete` frees the results) and insert into
    // `out` at the position that keeps `out` ordered by RSSI descending. The
    // buffer is bounded by the same `maxCount` cap as `out`; the contract pins
    // `maxCount == WIFI_SCAN_MAX_NETWORKS == 20`, so 20 x `long` = 80 B on
    // this frame — a small refinement to the §4.7 estimate (which assumed no
    // parallel RSSI buffer). Total per-`SCAN_WIFI` transient stack stays well
    // inside the 8 KB task stack.
    long rssiArr[cfg::WIFI_SCAN_MAX_NETWORKS];

    size_t written = 0;
    if (n > 0) {
        for (int i = 0; i < n && written < maxCount; ++i) {
            String ssid = WiFi.SSID(i);
            if (ssid.length() == 0) {
                continue;  // hidden / empty SSID — omit per contract.
            }
            // KNOWN LIMITATION (gatt-profile.yaml lines 89-92): an SSID
            // containing a comma splits into two bogus entries downstream.
            // The contract says log a WARNING naming the offending SSID but
            // still include it — the user may need that network. The WARNING
            // is emitted here (where the SSID is known) rather than from the
            // pure buildNetworksCsv (which has no logger).
            if (ssid.indexOf(',') >= 0) {
                LOG_WARNING(TAG_WIFI,
                            "SSID contains comma (will split in CSV): %s",
                            ssid.c_str());
            }
            // Deduplicate by SSID (case-sensitive — SSIDs are byte strings).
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
            // Insert at the position that keeps `out[]` sorted by RSSI
            // descending: walk from the end, shifting weaker entries one slot
            // right, until we find the first slot whose RSSI is >= the new
            // entry's. Stable on ties (later scans never out-rank earlier
            // same-RSSI ones).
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
    }

    // Free the cached scan list on EVERY exit path (success, zero networks,
    // scan error n == -1 / -2). The contract pins this: no scan result
    // memory leaks back to the heap idle pool.
    WiFi.scanDelete();

    if (stayAssociated) {
        if (WiFi.status() == WL_CONNECTED) {
            currentMode = modeBeforeScan;
        } else {
            // Rare: driver dropped the association during the scan. Be honest.
            currentMode = WifiMode::IDLE;
            LOG_WARNING(TAG_WIFI,
                        "SCAN_WIFI dropped STA association — transport now idle");
        }
    }

    if (n < 0) {
        LOG_WARNING(TAG_WIFI, "Wi-Fi scan failed (n=%d)", n);
        return 0;
    }
    return written;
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
            // Break on the first SSID that does not fit — do NOT keep
            // scanning for a shorter one. The list is RSSI-ordered; silently
            // dropping the strongest remaining network would be worse than a
            // clean break at the budget.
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
