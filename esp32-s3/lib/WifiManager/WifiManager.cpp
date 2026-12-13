#include "WifiManager.h"

#include <WiFi.h>
#include <esp_coexist.h>
#include <esp_wifi.h>

#include "BatteryMonitor.h"
#include "Config.h"
#include "Logger.h"

static wifiManager::WifiMode currentMode = wifiManager::WifiMode::IDLE;

namespace wifiManager {

// HISTORY / TRUTH ON ESP32-S3: these prefer*Coex() helpers were written to
// bias the RF arbiter via esp_coex_preference_set(). Disassembly of the
// framework's libcoexist.a (S3 build) shows coex_preference_set is a STUB —
// `movi a2, 0; retw` — it returns ESP_OK and does nothing; the preference API
// is only real on the original ESP32. The mitigations that actually work on
// this chip are (a) the BLE conn-interval stretch in
// bleConnectivity::onWifiUp() giving DHCP its RF window, and (b) modem-sleep
// management below. The stub calls are kept for the (unlikely) case of a
// future framework wiring them up, but the log lines must not claim the
// arbiter moved.
//
// Modem sleep MUST stay enabled whenever Bluetooth is also on — ESP-IDF aborts
// on WIFI_PS_NONE ("Should enable WiFi modem sleep when both WiFi and
// Bluetooth are enabled"). MIN_MODEM is the lightest legal mode.
static void preferWifiCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_WIFI);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(WIFI) failed: %d", static_cast<int>(err));
        return;
    }
    (void)WiFi.setSleep(WIFI_PS_MIN_MODEM);
    LOG_INFO(TAG_WIFI, "coex prefer=WIFI requested (no-op on S3) sleep=MIN_MODEM (BLE+STA)");
}

void preferBleCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_BT);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BT) failed: %d", static_cast<int>(err));
        return;
    }
    LOG_INFO(TAG_WIFI, "coex prefer=BT requested (no-op on S3, GATT notify window)");
}

bool isLinkUp() {
    if (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT) {
        return WiFi.status() == WL_CONNECTED;
    }
    return false;
}

// Shared by restoreCoex() and disconnect() — the teardown
// paths that all have to hand the arbiter back to BALANCE.
static void preferBalanceCoex() {
    const esp_err_t err = esp_coex_preference_set(ESP_COEX_PREFER_BALANCE);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_coex_preference_set(BALANCE) failed: %d", static_cast<int>(err));
        return;
    }
    LOG_INFO(TAG_WIFI, "coex prefer=BALANCE requested (no-op on S3)");
}

void restoreCoex() {
    if (isLinkUp()) {
        preferWifiCoex();
        return;
    }
    preferBalanceCoex();
}

// MIN_MODEM was only ever mandated by Bluetooth being enabled alongside Wi-Fi.
// Once BLE is torn down (the exclusivity invariant) leaving the AP under modem
// sleep for its whole life is pure latency/jitter on every TCP exchange — the
// app's 4 s status-poll budget notices. See the header for the legality rule.
void disablePowerSave() {
    // Sample the DRIVER's state before anything mutates it — the transition
    // log below is the serial witness that power save was actually lifted,
    // and sampling after WiFi.setSleep (which reaches the driver in STA
    // mode) made it read NONE and stay silent (hardware-observed).
    wifi_ps_type_t prev = WIFI_PS_NONE;
    (void)esp_wifi_get_ps(&prev);
    // Keep the Arduino wrapper's sticky _sleepEnabled consistent for later
    // STA transitions — but do NOT trust it: setSleep only reaches the
    // driver when the STA bit is set (no-op in AP-only mode), and getSleep
    // reads that same sticky static, so it cannot serve as an idempotence
    // guard either.
    (void)WiFi.setSleep(WIFI_PS_NONE);
    // The call that actually lands. In AP-only mode the AP interface never
    // modem-sleeps anyway, so the real payoff is STA/HOTSPOT plus making the
    // per-photo-GET re-assert hook honest instead of silently latched.
    // Legality (BT controller down) is the CALLER's guarantee — see the
    // header.
    const esp_err_t err = esp_wifi_set_ps(WIFI_PS_NONE);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_wifi_set_ps(WIFI_PS_NONE) failed: %d", static_cast<int>(err));
        return;
    }
    // Read the driver back: ESP_OK only witnesses "the call was legal", not
    // "the driver is in PS_NONE" (hardware-observed jitter with a clean
    // ESP_OK on the BLE→STA handoff path).
    wifi_ps_type_t now = WIFI_PS_NONE;
    (void)esp_wifi_get_ps(&now);
    if (now != WIFI_PS_NONE) {
        LOG_WARNING(TAG_WIFI, "power save still ps=%d after WIFI_PS_NONE", static_cast<int>(now));
        return;
    }
    // Log only on an actual transition: the photo-transfer hook re-asserts
    // this on every GET /photos/{id}, and a per-download line would drown
    // the feed.
    if (prev != WIFI_PS_NONE) {
        batteryMonitor::loadChanged();
        LOG_INFO(TAG_WIFI, "WiFi power save disabled (BLE down, ps=%d)", static_cast<int>(now));
    }
}

// The STA in the BLE-provisioned path ASSOCIATES under MIN_MODEM (mandatory
// while the BT controller is up) and announces PM=0 to the AP only via the
// single null-data frame that disablePowerSave() triggers — emitted at the
// tail of the coex-degraded BLE-teardown window. An AP that misses that frame
// keeps the STA in its power-save table and serves it at DTIM pace only:
// hardware-observed 60–1700 ms ping RTT at 0 % loss. Toggling the driver
// through MIN_MODEM and back forces a fresh PM announcement now that the
// radio is clean. Same legality rule as disablePowerSave(): BT must be down.
void reassertLinkPowerState() {
    if (WiFi.status() != WL_CONNECTED) {
        return;  // No association to (re-)announce anything on.
    }
    (void)esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
    // Keeps the Arduino sticky _sleepEnabled at NONE for later transitions,
    // then lands the driver call that emits the PM=0 null-data frame.
    disablePowerSave();
    LOG_INFO(TAG_WIFI, "PM=0 re-announced to AP (post BLE teardown)");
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
    batteryMonitor::endLoad();
    LOG_INFO(TAG_WIFI, "Cancelling in-flight async Wi-Fi op");
    if (s_asyncKind == AsyncKind::ScanRunning || s_asyncKind == AsyncKind::ScanSettle) {
        WiFi.scanDelete();
    }
    if (s_asyncKind == AsyncKind::Connect) {
        // eraseap=true everywhere we disconnect: with WiFi.persistent(false)
        // the driver no longer writes credentials, so the erase is
        // belt-and-braces to scrub any record a pre-no-memory firmware left in
        // nvs.net80211 on a device flashed over the old build.
        WiFi.disconnect(false, true);
        // beginConnect biased the arbiter with preferWifiCoex before
        // WiFi.begin; the session continues over BLE, so hand the radio back.
        // Connect arm only — scans set no persistent bias, and forcing BALANCE
        // on a scan-cancel while associated would drop a live STA's
        // PREFER_WIFI.
        preferBalanceCoex();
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
    batteryMonitor::beginLoad();
    const char* label = (resultMode == WifiMode::HOTSPOT) ? "HOTSPOT" : "STA";
    LOG_INFO(TAG_WIFI, "Connecting to %s: %s (async)", label, ssid.c_str());

    // Prefer Wi-Fi *before* WiFi.begin: under a live BLE GATT session the
    // default arbiter starves DHCP after STA_CONNECTED (assoc succeeds, no
    // IP, then our timeout tears the link down with ASSOC_LEAVE).
    preferWifiCoex();

    // Never let the driver copy these credentials into nvs.net80211: nothing
    // about a connection survives a power cycle, and every bring-up carries
    // its own SSID/password from the request that asked for it.
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid.c_str(), password.c_str());
    // No driver-initiated reconnects: a dropped link is reported and stays
    // down until the app asks again. (The driver still retries ONCE on the
    // first failed association regardless of this flag — that single retry
    // lands inside our own WIFI_CONNECT_TIMEOUT_MS window, so the UI still
    // sees one piloted attempt with one terminal outcome.)
    WiFi.setAutoReconnect(false);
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
        batteryMonitor::endLoad();
        const char* label = (currentMode == WifiMode::HOTSPOT) ? "HOTSPOT" : "STA";
        // assoc/RSSI/channel/PHY in the success line: the bench (and any
        // slow-join report) reads link quality straight off the serial log.
        // The PHY flags name what the AP negotiated — an "b" - only or
        // non-"n" association caps throughput regardless of RSSI.
        wifi_ap_record_t ap{};
        const bool haveAp = (esp_wifi_sta_get_ap_info(&ap) == ESP_OK);
        LOG_INFO(TAG_WIFI,
                 "Wi-Fi connected (%s): %s (assoc %lu ms, RSSI %d dBm, channel %d, phy=%s%s%s)",
                 label, WiFi.localIP().toString().c_str(),
                 static_cast<unsigned long>(millis() - s_connectStartMs),
                 static_cast<int>(WiFi.RSSI()), static_cast<int>(WiFi.channel()),
                 (haveAp && ap.phy_11b) ? "b" : "", (haveAp && ap.phy_11g) ? "g" : "",
                 (haveAp && ap.phy_11n) ? "n" : "");
        return AsyncPoll::Succeeded;
    }
    if ((millis() - s_connectStartMs) >= cfg::WIFI_CONNECT_TIMEOUT_MS) {
        // Log the driver status so "assoc without DHCP" is diagnosable on-serial
        // (STA_CONNECTED event with status still != WL_CONNECTED).
        LOG_ERROR(TAG_WIFI, "Wi-Fi connection failed (timeout) status=%d ip=%s",
                  static_cast<int>(WiFi.status()), WiFi.localIP().toString().c_str());
        WiFi.disconnect(false, true);
        s_asyncKind = AsyncKind::None;
        batteryMonitor::endLoad();
        // The attempt is over and the session continues over BLE: without
        // this, beginConnect's PREFER_WIFI outlives the failed attempt and
        // the follow-on BLE-only session runs Wi-Fi-biased (dropped Status
        // notifies under load).
        preferBalanceCoex();
        return AsyncPoll::Failed;
    }
    return AsyncPoll::InProgress;
}

// ---------------------------------------------------------------------------
// Wi-Fi surface lifecycle (see the header). The surface outlives the BLE link
// that raised it, so it needs its own inactivity deadline.
// ---------------------------------------------------------------------------

// 0 = no deadline armed. Written from loop()/HTTP handlers (Core 0) only.
// Bounds any Wi-Fi transport's surface (STA or HOTSPOT).
static uint32_t s_wifiDeadlineMs = 0;
bool deadlineReached(uint32_t nowMs, uint32_t deadlineMs) {
    // Signed difference, not `now > deadline`: millis() wraps every ~49.7 days
    // and the naive comparison flips to "not reached" for the whole window
    // spanning the wrap.
    return static_cast<int32_t>(nowMs - deadlineMs) >= 0;
}

void noteWifiActivity() {
    // Every Wi-Fi mode: the deadline bounds the SURFACE, and STA/HOTSPOT
    // sessions had no bound at all before this feature.
    if (currentMode != WifiMode::STA && currentMode != WifiMode::HOTSPOT) {
        return;
    }
    s_wifiDeadlineMs = millis() + cfg::WIFI_SURFACE_IDLE_TIMEOUT_MS;
    // 0 is the "no deadline armed" sentinel; the sum lands on it once per
    // millis() wrap. Nudging by 1 ms is cheaper than a second state flag.
    if (s_wifiDeadlineMs == 0) {
        s_wifiDeadlineMs = 1;
    }
}

// Run on the ARDUINO EVENT TASK, not loopTask. They may only set flags: no
// radio calls, no logging (logger::log parks ~1 KB of arrays on the frame), no
// touching s_wifiDeadlineMs. tickWifiSurface() does all of that on loopTask.
SurfaceTick tickWifiSurface() {
    const bool wifiUp = (currentMode == WifiMode::STA || currentMode == WifiMode::HOTSPOT);
    if (!wifiUp) {
        s_wifiDeadlineMs = 0;
        return SurfaceTick::NoWifi;
    }
    if (s_wifiDeadlineMs == 0) {
        // Wi-Fi up with no deadline armed — the normal case on the first tick
        // after a bring-up. Arm rather than expire instantly.
        noteWifiActivity();
        return SurfaceTick::Alive;
    }
    return deadlineReached(millis(), s_wifiDeadlineMs) ? SurfaceTick::Expired : SurfaceTick::Alive;
}

// Undo disablePowerSave() while the driver is still alive — the ONE legal way
// to bring Bluetooth (back) up beside a live Wi-Fi transport, and what every
// Wi-Fi teardown runs first. The power-save mode is not a per-init setting:
// esp_wifi_set_ps() writes a static inside the Wi-Fi library that
// esp_wifi_deinit() does not reset, and the Arduino WIFI_OFF path deinits the
// driver. So a STA that ran at PS_NONE (legal: BT was down) leaves PS_NONE
// behind for the NEXT bring-up, and a bring-up beside an advertising NimBLE
// then aborts in wifi_hw_start → coex_update_lpclk_interval →
// coex_core_disable (hardware-observed 2026-08-22 on the old revert ladder;
// the "Should enable WiFi modem sleep when both WiFi and Bluetooth are
// enabled" rule). The Arduino sticky _sleepEnabled is only re-applied on
// STA_START, which is after the hardware start that aborts, and WiFi.setSleep
// never reaches the driver in AP-only mode — so the driver itself must be put
// back at MIN_MODEM here. Legal in every state; no-op when the driver is not
// initialised.
void enableModemSleepForBle() {
    wifi_ps_type_t prev = WIFI_PS_MIN_MODEM;
    if (esp_wifi_get_ps(&prev) != ESP_OK) {
        return;  // driver not initialised — nothing retained to undo
    }
    (void)WiFi.setSleep(WIFI_PS_MIN_MODEM);  // sticky wrapper state too
    const esp_err_t err = esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
    if (err != ESP_OK) {
        LOG_WARNING(TAG_WIFI, "esp_wifi_set_ps(MIN_MODEM) before teardown failed: %d",
                    static_cast<int>(err));
        return;
    }
    if (prev == WIFI_PS_NONE) {
        LOG_INFO(TAG_WIFI, "modem sleep re-enabled for BLE (ps=%d -> %d)", static_cast<int>(prev),
                 static_cast<int>(WIFI_PS_MIN_MODEM));
    }
}

// Mirror of enableModemSleepForBle(): once Bluetooth is fully deinited again
// (a SWITCH:ble that timed out beside a kept Wi-Fi link), lift modem sleep
// and, on a STA, re-announce PM=0 to the AP. Same legality rule as
// disablePowerSave(): BT must be down.
void restoreLinkPowerAfterBle() {
    disablePowerSave();
    if (currentMode == WifiMode::STA) {
        reassertLinkPowerState();
    }
}

void disconnect() {
    batteryMonitor::loadChanged();
    cancelAsync();
    enableModemSleepForBle();
    WiFi.disconnect(true, true);
    currentMode = WifiMode::IDLE;
    preferBalanceCoex();
    LOG_INFO(TAG_WIFI, "Wi-Fi disconnected");
}

WifiMode getMode() { return currentMode; }

const char* transportKind() {
    switch (currentMode) {
        case WifiMode::STA:
            return "wifi_sta";
        case WifiMode::HOTSPOT:
            return "wifi_hotspot";
        case WifiMode::IDLE:
        default:
            return "idle";
    }
}

String getIPAddress() { return WiFi.localIP().toString(); }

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

// NO CREDENTIAL STORAGE, DELIBERATELY.
//
// SOLE EXCEPTION: /config.json on the SD card is a diagnostic-only opt-in
// override (lib/BootConfig) — its credentials are read per-boot from SD,
// never written to NVS, and WiFi.persistent(false) stays enforced. Absent
// file, this invariant holds verbatim.
//
// `saveCredentials` / `loadCredentials` / `hasStoredCredentials` used to live
// here, backed by the `ssid` / `password` keys of the `wifi_creds` namespace.
// They are gone: nothing about a connection survives a power cycle, so every
// session has to establish one for real rather than replay a cached one — which
// is what stale credentials were quietly doing (a wrong password re-tried on
// every boot reads as a flaky radio, not as bad credentials).
//
// Every Wi-Fi bring-up therefore takes its SSID and password from the request
// that asked for it — `CONNECT:` and `HOTSPOT:` carry them, and both already
// passed them straight to `beginConnect()`; NVS was only ever written
// afterwards. `START_AP` needs none. The `provisioning_strategy` preference
// that shared the namespace is gone with them: with no stored network there is
// nothing for a strategy to choose between.

bool beginScan() {
    if (isAsyncBusy()) {
        return false;
    }
    batteryMonitor::beginLoad();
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
            batteryMonitor::endLoad();
            return false;
        }
        s_asyncKind = AsyncKind::ScanRunning;
        return true;
    }

    WiFi.disconnect(false, true);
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
            batteryMonitor::endLoad();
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
    batteryMonitor::endLoad();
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
