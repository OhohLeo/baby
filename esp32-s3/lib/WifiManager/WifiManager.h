#ifndef WIFI_MANAGER_H
#define WIFI_MANAGER_H

#include <Arduino.h>

namespace wifiManager {

enum class WifiMode : uint8_t { IDLE, STA, AP, HOTSPOT };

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
// channelOverride 0 → cfg::SOFTAP_CHANNEL; 1-13 → that channel (diagnostic
// boot config only — lets a bench A/B channel congestion).
bool startSoftAP(uint8_t channelOverride = 0);

// ---------------------------------------------------------------------------
// SoftAP lifecycle. The AP is NOT a slave of the BLE link: BLE is only the
// trigger that raises it, and once it is up it is the app's only route to the
// device. So it gets its own inactivity deadline here rather than in main.cpp
// — src/ is not compiled into `pio test`, so policy left there is untestable
// (same reason buildNetworksCsv lives in this library).
// ---------------------------------------------------------------------------
enum class ApTick : uint8_t {
    NoAp,     // not in AP mode — no deadline to enforce
    Alive,    // AP up, inside cfg::SOFTAP_IDLE_TIMEOUT_MS
    Expired,  // AP up, deadline passed — the owner should tear it down
};

// Reset the AP inactivity deadline. No-op unless mode == AP, so HTTP/BLE
// activity on a STA link cannot arm a phantom AP deadline.
void noteApActivity();

// Once per loop() tick. Consumes any pending AP station connect/disconnect
// event (logging `SoftAP stations=<n>` and refreshing the deadline), then
// reports whether the deadline has passed.
ApTick tickSoftAp();

// AP-only teardown: drops the radio, mode → IDLE, coex → BALANCE. Returns
// false if no AP was up. `disconnect()` delegates its AP branch here so there
// is exactly one implementation.
bool stopSoftAp();

bool isSoftApActive();

// WiFi.softAPgetStationNum(), 0 when not in AP mode. Logging/diagnostics only:
// an associated-but-silent client must not keep the device awake.
uint8_t softApStationCount();

// Rollover-safe deadline comparison — the signed-difference idiom already used
// by pollScan()'s settle wait. Every deadline in the SoftAP lifecycle (AP idle,
// teardown grace, sleep stagger) goes through this one pure, unit-testable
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
// → WIFI if STA/AP/HOTSPOT is up, else BALANCE.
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
// mandatory before bleConnectivity::init() beside a live STA/AP, and run by
// every Wi-Fi teardown so a later bring-up never starts at PS_NONE beside BT.
void enableModemSleepForBle();
// disablePowerSave() + (STA) reassertLinkPowerState(): after BLE went down
// again with the Wi-Fi link kept. Legal only with the BT controller deinited.
void restoreLinkPowerAfterBle();
// True while our mode says associated/AP and the driver agrees (STA/HOTSPOT).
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
