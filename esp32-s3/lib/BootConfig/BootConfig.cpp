#include "BootConfig.h"

#include <ArduinoJson.h>
#include <SD_MMC.h>

#include "Config.h"
#include "Logger.h"
#include "Storage.h"

static bootConfig::Config s_config;

static constexpr char TAG_BOOTCFG[] = "BOOTCFG";
static constexpr char CONFIG_PATH[] = "/config.json";
// Well above the schema's worst case; anything bigger is not our file.
static constexpr size_t CONFIG_MAX_BYTES = 2048;

namespace bootConfig {

const char* modeLabel(Mode mode) {
    switch (mode) {
        case Mode::WifiSta:
            return "wifi_sta";
        case Mode::WifiAp:
            return "wifi_ap";
        case Mode::Ble:
            return "ble";
        default:
            return "none";
    }
}

bool parse(const char* json, Config& out) {
    out = Config{};
    JsonDocument doc;
    if (deserializeJson(doc, json)) {
        LOG_ERROR(TAG_BOOTCFG, "config.json: malformed JSON — stock boot");
        return false;
    }
    const int version = doc["version"] | 0;
    if (version != 1) {
        LOG_ERROR(TAG_BOOTCFG, "config.json: unsupported version %d — stock boot", version);
        return false;
    }
    const String mode = String(doc["mode"] | "");
    if (mode == "ble") {
        out.mode = Mode::Ble;
        return true;
    }
    if (mode == "wifi_ap") {
        const int channel = doc["softap"]["channel"] | 0;
        if (channel < 0 || channel > 13) {
            LOG_ERROR(TAG_BOOTCFG, "config.json: softap.channel %d out of 1-13 — stock boot",
                      channel);
            return false;
        }
        out.mode = Mode::WifiAp;
        out.softApChannel = static_cast<uint8_t>(channel);
        return true;
    }
    if (mode == "wifi_sta") {
        const String ssid = String(doc["wifi"]["ssid"] | "");
        const String password = String(doc["wifi"]["password"] | "");
        if (ssid.length() == 0 || ssid.length() > 32) {
            LOG_ERROR(TAG_BOOTCFG, "config.json: wifi.ssid missing or over 32 chars — stock boot");
            return false;
        }
        if (password.length() > 64) {
            // Never log the value — length only.
            LOG_ERROR(TAG_BOOTCFG, "config.json: wifi.password over 64 chars — stock boot");
            return false;
        }
        out.mode = Mode::WifiSta;
        snprintf(out.ssid, sizeof(out.ssid), "%s", ssid.c_str());
        snprintf(out.password, sizeof(out.password), "%s", password.c_str());
        return true;
    }
    LOG_ERROR(TAG_BOOTCFG, "config.json: unknown mode '%s' — stock boot", mode.c_str());
    return false;
}

bool load() {
    s_config = Config{};
    if (!storage::ensureMounted()) {
        // No card, no diagnostic — silent by design: the stock (production)
        // boot has no reason to mention a file that cannot exist.
        return false;
    }
    // Raw text lives outside the lock so the parse never holds the SD bus.
    char raw[CONFIG_MAX_BYTES + 1];
    size_t readBytes = 0;
    {
        storage::SdLock guard;
        if (!guard.held()) {
            LOG_WARNING(TAG_BOOTCFG, "config.json: SD bus busy — stock boot");
            return false;
        }
        if (!SD_MMC.exists(CONFIG_PATH)) {
            // One INFO line, not silence: "file not taken" and "file absent"
            // are indistinguishable on the bench otherwise (wrong name,
            // wrong folder, hidden .txt extension...).
            LOG_INFO(TAG_BOOTCFG, "no %s on the SD card — stock boot", CONFIG_PATH);
            return false;
        }
        File file = SD_MMC.open(CONFIG_PATH, FILE_READ);
        if (!file) {
            LOG_ERROR(TAG_BOOTCFG, "config.json: present but unreadable — stock boot");
            return false;
        }
        const size_t size = file.size();
        if (size > CONFIG_MAX_BYTES) {
            LOG_ERROR(TAG_BOOTCFG, "config.json: %u bytes exceeds %u — stock boot",
                      static_cast<unsigned int>(size),
                      static_cast<unsigned int>(CONFIG_MAX_BYTES));
            file.close();
            return false;
        }
        readBytes = file.read(reinterpret_cast<uint8_t*>(raw), size);
        file.close();
    }
    raw[readBytes] = '\0';
    LOG_INFO(TAG_BOOTCFG, "%s found (%u bytes) — parsing", CONFIG_PATH,
             static_cast<unsigned int>(readBytes));
    if (!parse(raw, s_config)) {
        s_config = Config{};
        return false;
    }
    return true;
}

const Config& get() { return s_config; }

bool active() { return s_config.mode != Mode::None; }

}  // namespace bootConfig
