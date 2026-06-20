#ifndef WIFI_MANAGER_H
#define WIFI_MANAGER_H

#include <Arduino.h>

namespace wifiManager {

enum class WifiMode : uint8_t {
    IDLE,
    STA,
    AP,
    HOTSPOT
};

bool connectSTA(const String& ssid, const String& password);
bool startSoftAP();
bool connectHotspot(const String& ssid, const String& password);
void disconnect();
WifiMode getMode();
String getIPAddress();
int getRSSI();
String getSSID();

}

#endif
