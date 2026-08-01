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

// Boot Wi-Fi provisioning policy (NVS-backed). Default is REJOIN_FIRST.
enum class ProvisioningStrategy : uint8_t {
    REJOIN_FIRST,
    SCAN_FIRST
};

bool connectSTA(const String& ssid, const String& password);
bool startSoftAP();
bool connectHotspot(const String& ssid, const String& password);
void disconnect();
WifiMode getMode();
String getIPAddress();
int getRSSI();
String getSSID();

// BLE TRANSPORT:<kind> / HTTP current_transport string for the current mode.
// Never returns "ethernet" (reserved; no PHY). Does not mutate state.
const char* transportKind();

// One-shot blocking Wi-Fi scan. Writes up to `maxCount` deduplicated,
// strongest-RSSI-first SSIDs into `out`, dropping hidden/empty SSIDs. Forces
// WIFI_STA (tearing the SoftAP down if it is up — a WARNING naming the AP->STA
// transition is logged first when `getMode() == WifiMode::AP`). After the
// SoftAP teardown, currentMode is synced to IDLE so STATUS / GET /status do
// not lie. When STA/HOTSPOT is already associated, scans **without**
// `WiFi.disconnect()` so SCAN_WIFI does not ASSOC_LEAVE the provisioned link.
// Frees the cached scan list via `WiFi.scanDelete()` on every exit path.
// Returns the number of SSIDs written (0 if no networks found or scan error).
size_t scanNetworks(String* out, size_t maxCount);

// Pure, unit-testable off-hardware CSV formatter. Joins `ssids[0..count-1]`
// into a single `"SSID1,SSID2,..."` string, breaking on the first SSID that
// does not fit the `maxBytes` body budget (no trailing comma). Empty input
// (`count == 0` or `ssids == nullptr`) or a single SSID longer than the budget
// yields an empty `String`. Caller computes `maxBytes` from the negotiated
// MTU per contracts/ble/gatt-profile.yaml (NETWORKS:<csv> truncation formula).
String buildNetworksCsv(const String* ssids, size_t count, size_t maxBytes);

bool saveCredentials(const String& ssid, const String& password);
bool loadCredentials(String& ssid, String& password);
bool hasStoredCredentials();
bool autoReconnect();

ProvisioningStrategy getProvisioningStrategy();
// Persists strategy to NVS. Returns false for an unknown string (no write).
bool setProvisioningStrategy(const String& value);
// Canonical string for the current strategy (rejoin_first | scan_first).
const char* provisioningStrategyString();

}

#endif
