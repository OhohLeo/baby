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

// Non-blocking connect / scan poll results. Call from loop() each tick.
enum class AsyncPoll : uint8_t {
    Idle,        // no async op in flight
    InProgress,  // still waiting
    Succeeded,   // terminal success (scan: results written to out[])
    Failed       // terminal failure / timeout
};

// Start STA/HOTSPOT association (non-blocking). Returns false if another
// async connect/scan is already running.
bool beginConnect(const String& ssid, const String& password, WifiMode resultMode);

// Poll an in-flight beginConnect(). Succeeded → mode set + coexistence tuned.
AsyncPoll pollConnect();

// SoftAP bring-up is short; kept synchronous (one loop iteration).
bool startSoftAP();

// Prepare radio + kick off an async scan. Returns false if busy.
bool beginScan();

// Poll an in-flight beginScan(). On Succeeded, writes up to maxCount SSIDs
// into out (deduped, strongest-RSSI-first) and sets *written. Always frees
// the driver scan cache on a terminal result.
AsyncPoll pollScan(String* out, size_t maxCount, size_t* written);

// Abort any in-flight connect/scan (BLE central left, tear-down).
void cancelAsync();
bool isAsyncBusy();

void disconnect();
WifiMode getMode();
String getIPAddress();
int getRSSI();
String getSSID();

// RF arbiter helpers for BLE Status notifies that must land right after a
// Wi-Fi scan (single radio). preferBleCoex → ESP_COEX_PREFER_BT; restoreCoex
// → WIFI if STA/AP/HOTSPOT is up, else BALANCE.
void preferBleCoex();
void restoreCoex();
// True while our mode says associated/AP and the driver agrees (STA/HOTSPOT).
bool isLinkUp();

// BLE TRANSPORT:<kind> / HTTP current_transport string for the current mode.
// Never returns "ethernet" (reserved; no PHY). Does not mutate state.
const char* transportKind();

// Pure, unit-testable off-hardware CSV formatter. Joins `ssids[0..count-1]`
// into a single `"SSID1,SSID2,..."` string, breaking on the first SSID that
// does not fit the `maxBytes` body budget (no trailing comma).
String buildNetworksCsv(const String* ssids, size_t count, size_t maxBytes);

bool saveCredentials(const String& ssid, const String& password);
bool loadCredentials(String& ssid, String& password);
bool hasStoredCredentials();

ProvisioningStrategy getProvisioningStrategy();
// Persists strategy to NVS. Returns false for an unknown string (no write).
bool setProvisioningStrategy(const String& value);
// Canonical string for the current strategy (rejoin_first | scan_first).
const char* provisioningStrategyString();

}

#endif
