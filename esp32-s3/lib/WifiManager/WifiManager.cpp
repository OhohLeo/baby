#include "WifiManager.h"
#include "Config.h"
#include "Logger.h"

#include <WiFi.h>

static wifiManager::WifiMode currentMode = wifiManager::WifiMode::IDLE;

namespace wifiManager {

bool connectSTA(const String& ssid, const String& password) {
    LOG_INFO(TAG_WIFI, "Connecting to STA: %s", ssid.c_str());
    
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid.c_str(), password.c_str());
    
    uint32_t startMs = millis();
    while (WiFi.status() != WL_CONNECTED && (millis() - startMs) < cfg::WIFI_CONNECT_TIMEOUT_MS) {
        delay(100);
    }
    
    if (WiFi.status() == WL_CONNECTED) {
        currentMode = WifiMode::STA;
        LOG_INFO(TAG_WIFI, "Wi-Fi connected (STA): %s", WiFi.localIP().toString().c_str());
        return true;
    }
    
    LOG_ERROR(TAG_WIFI, "Wi-Fi connection failed (timeout)");
    return false;
}

bool startSoftAP() {
    LOG_INFO(TAG_WIFI, "Starting SoftAP: %s", cfg::SOFTAP_SSID);
    
    WiFi.mode(WIFI_AP);
    bool result = WiFi.softAP(
        cfg::SOFTAP_SSID,
        cfg::SOFTAP_PASSWORD,
        cfg::SOFTAP_CHANNEL,
        WIFI_AUTH_WPA2_PSK,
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
    LOG_INFO(TAG_WIFI, "Connecting to hotspot: %s", ssid.c_str());
    
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid.c_str(), password.c_str());
    
    uint32_t startMs = millis();
    while (WiFi.status() != WL_CONNECTED && (millis() - startMs) < cfg::WIFI_CONNECT_TIMEOUT_MS) {
        delay(100);
    }
    
    if (WiFi.status() == WL_CONNECTED) {
        currentMode = WifiMode::HOTSPOT;
        LOG_INFO(TAG_WIFI, "Wi-Fi connected (HOTSPOT): %s", WiFi.localIP().toString().c_str());
        return true;
    }
    
    LOG_ERROR(TAG_WIFI, "Hotspot connection failed (timeout)");
    return false;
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

}
