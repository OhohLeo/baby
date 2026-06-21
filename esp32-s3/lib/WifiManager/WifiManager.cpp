#include "WifiManager.h"
#include "Config.h"
#include "Logger.h"

#include <WiFi.h>
#include <Preferences.h>

static wifiManager::WifiMode currentMode = wifiManager::WifiMode::IDLE;

namespace wifiManager {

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
    LOG_INFO(TAG_WIFI, "Wi-Fi disconnected");
}

WifiMode getMode() {
    return currentMode;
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

}
