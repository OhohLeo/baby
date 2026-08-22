#ifndef WIFI_MANAGER_H
#define WIFI_MANAGER_H

#include <Arduino.h>

namespace wifiManager {

enum class WifiMode : uint8_t { IDLE, STA, HOTSPOT };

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

// ---------------------------------------------------------------------------
// Wi-Fi surface lifecycle. A Wi-Fi transport is NOT a slave of the BLE link:
// BLE is only the trigger that raises it, and under the exclusivity invariant
// BLE is torn down for the whole Wi-Fi session — so there is no heartbeat left
// to prove the app is still there. The surface therefore gets its own
// inactivity deadline here rather than in src/ — src/ is not compiled into
// `pio test`, so policy left there is untestable (same reason
// buildNetworksCsv lives in this library).
//
// Applies to EVERY Wi-Fi mode. HTTP request activity is the only presence
// signal: a device that joined someone else's network has no station table to
// consult, so there is nothing else to ask.
// ---------------------------------------------------------------------------
enum class SurfaceTick : uint8_t {
    NoWifi,   // not on a Wi-Fi transport — no deadline to enforce
    Alive,    // Wi-Fi up, inside cfg::WIFI_SURFACE_IDLE_TIMEOUT_MS
    Expired,  // Wi-Fi up, deadline passed — the owner should tear it down
};

// Reset the Wi-Fi surface inactivity deadline. No-op unless a Wi-Fi transport
// is up, so BLE activity cannot arm a phantom deadline.
void noteWifiActivity();

// Once per loop() tick. Reports whether the inactivity deadline has passed.
SurfaceTick tickWifiSurface();

// Rollover-safe deadline comparison — the signed-difference idiom already used
// by pollScan()'s settle wait. Every deadline in the Wi-Fi surface lifecycle
// (idle, teardown grace, sleep stagger) goes through this one pure, unit-testable
// function instead of open-coding `millis() - x > y` per site.
bool deadlineReached(uint32_t nowMs, uint32_t deadlineMs);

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
// → WIFI if STA/HOTSPOT is up, else BALANCE.
void preferBleCoex();
void restoreCoex();
// WIFI_PS_NONE. Legal ONLY once Bluetooth is fully deinited (ESP-IDF aborts on
// PS_NONE with BT enabled) — call it right after bleConnectivity::teardown().
// Every bring-up path re-enters MIN_MODEM via preferWifiCoex(), so this never
// leaks into a BLE+Wi-Fi window.
void disablePowerSave();
// Force a fresh PM=0 announcement to the AP (MIN_MODEM→NONE toggle) for a STA
// that associated under modem sleep while BLE was up. Same legality rule as
// disablePowerSave(); no-op unless associated.
void reassertLinkPowerState();
// MIN_MODEM in the DRIVER (not just the Arduino sticky) while Wi-Fi is alive —
// mandatory before bleConnectivity::init() beside a live STA/HOTSPOT, and run by
// every Wi-Fi teardown so a later bring-up never starts at PS_NONE beside BT.
void enableModemSleepForBle();
// disablePowerSave() + (STA) reassertLinkPowerState(): after BLE went down
// again with the Wi-Fi link kept. Legal only with the BT controller deinited.
void restoreLinkPowerAfterBle();
// True while our mode says associated and the driver agrees (STA/HOTSPOT).
bool isLinkUp();

// BLE TRANSPORT:<kind> / HTTP current_transport string for the current mode.
// Never returns "ethernet" (reserved; no PHY). Does not mutate state.
const char* transportKind();

// Pure, unit-testable off-hardware CSV formatter. Joins `ssids[0..count-1]`
// into a single `"SSID1,SSID2,..."` string, breaking on the first SSID that
// does not fit the `maxBytes` body budget (no trailing comma).
String buildNetworksCsv(const String* ssids, size_t count, size_t maxBytes);

// NO credential accessors: Wi-Fi credentials are never stored. Every bring-up
// takes them from the request that asked for it (`CONNECT:` / `HOTSPOT:`), so
// nothing about a connection survives a power cycle. See the note in the .cpp.

}  // namespace wifiManager

#endif
