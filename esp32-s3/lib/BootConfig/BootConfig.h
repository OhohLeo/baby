#ifndef BOOT_CONFIG_H
#define BOOT_CONFIG_H

#include <Arduino.h>

// DIAGNOSTIC boot-transport override, read from `/config.json` on the SD card.
//
// Purpose: bench Wi-Fi and BLE performance in ISOLATION — the device boots
// straight into one exclusive transport, skipping the BLE→Wi-Fi hand-off
// entirely. This is the sole sanctioned exception to the "no boot Wi-Fi
// policy / no credential storage" invariants (src/main.cpp, WifiManager.cpp):
// absent file, those invariants hold verbatim; present file, setup() logs a
// loud DIAGNOSTIC banner so a bench device can never be mistaken for a
// production one.
//
// Schema (strict; see config.example.json at the repo's esp32-s3/ root):
//   {
//     "version": 1,                                  // required, must be 1
//     "mode": "wifi_sta" | "wifi_ap" | "ble",        // required
//     "wifi": { "ssid": "...", "password": "..." },  // required for wifi_sta
//     "softap": { "channel": 6 }                     // optional, wifi_ap only
//   }
// - wifi_sta: join the given network directly from boot, BLE never started.
//   On failure: ONE stock-timeout attempt, then fall back to the stock BLE
//   advertising boot (the device is never radio-dead).
// - wifi_ap: raise the stock SoftAP (SSID/password/max_clients from Config.h)
//   on the given channel (1-13; omit for the stock channel), BLE never
//   started.
// - ble: literally the stock boot — exists so the file can stay on the card
//   while benching BLE.
//
// Placement: copy to the SD card root as /config.json — via a card reader, or
// over USB MSC (--enable-usb-msc build); MSC-written files apply on the NEXT
// reboot since the file is read once in setup().
//
// Fail-safe: any parse/validation error (bad version, unknown mode, missing
// field, file > 2 KB, malformed JSON) → one LOG_ERROR + 100% stock boot.
// A bad file must never brick the device.
//
// Security: the Wi-Fi password sits in plaintext on the SD card — an accepted
// BENCH risk. Credentials are read per-boot from SD and never written to NVS
// (WiFi.persistent(false) stays enforced); this module never logs them.
//
// Bench methodology (attributing "Wi-Fi is slow"):
//   1. GET /perftest?bytes=N  → RAM-source throughput: radio/TCP alone.
//   2. GET /photos/<id>       → adds the SD read path; the delta is the card.
//   3. ping <ip>              → latency/jitter; hundreds of ms = power save
//      or RF trouble, not throughput.
//   Compare wifi_sta vs wifi_ap (channels 1/6/11) vs the stock BLE→Wi-Fi
//   boot to isolate the hand-off itself.
namespace bootConfig {

enum class Mode : uint8_t { None, WifiSta, WifiAp, Ble };

struct Config {
    Mode mode = Mode::None;
    char ssid[33]{};      // 802.11 max 32 + NUL
    char password[65]{};  // WPA2 max 64 + NUL
    uint8_t softApChannel = 0;  // 0 = stock cfg::SOFTAP_CHANNEL
};

// Mount the SD card and read /config.json. Returns true iff a valid config
// was loaded (get()/active() reflect it). false — absent card, absent file,
// or invalid content — means STOCK boot.
bool load();

// Pure parse+validate of a JSON document (no SD involved) — split out so the
// unit suite can exercise the fail-safe matrix without a card.
bool parse(const char* json, Config& out);

const Config& get();

// True when load() accepted a config (mode != None).
bool active();

// Log-friendly mode label ("wifi_sta" | "wifi_ap" | "ble" | "none").
const char* modeLabel(Mode mode);

}  // namespace bootConfig

#endif
