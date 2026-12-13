#include "WallClock.h"

#include <Arduino.h>
#include <Preferences.h>
#include <esp_attr.h>
#include <freertos/FreeRTOS.h>
#include <sys/time.h>

#include <atomic>
#include <cstdio>
#include <ctime>

#include "ClockCodec.h"
#include "Config.h"
#include "Logger.h"

namespace wallClock {
namespace {

// Guards RTC memory that has never been written (power-on: the section is NOT
// initialised, so it holds whatever the SRAM powered up with).
constexpr uint32_t kRetainedMagic = 0xC10C0001;

struct Retained {
    uint32_t magic;
    bool known;
    int16_t offset;
};

// RTC_NOINIT, not RTC_DATA: RTC_DATA is re-initialised by every reset that is
// not a deep-sleep wake, which would throw the time away on a panic reboot
// even though IDF kept the system time on the RTC timer across it. The magic
// is what makes the uninitialised section safe to read after power-on.
RTC_NOINIT_ATTR Retained s_retained;

// now()/set() run on several tasks; the two fields must be read as a pair.
portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;

// set() -> tick() hand-off. The offset is stored before the flag is raised and
// read after it is taken, so tick() never persists an offset older than the
// set that armed it.
std::atomic<bool> s_persistPending{false};
std::atomic<int16_t> s_pendingOffset{0};

// What NVS holds, cached so tick() writes only on change (the app sets the
// clock on every connection; NVS wear must not scale with that). loopTask and
// setup() only. Loaded at boot only where the seeding needs it (the POC);
// elsewhere on the first persist, which keeps NVS off the wake-to-capture path.
bool s_nvsLoaded = false;
bool s_nvsHasOffset = false;
int16_t s_nvsOffset = 0;

uint32_t systemUtc() {
    const time_t t = time(nullptr);
    return t > 0 ? static_cast<uint32_t>(t) : 0;
}

void setSystemTime(uint32_t utc) {
    timeval tv{};
    tv.tv_sec = static_cast<time_t>(utc);
    tv.tv_usec = 0;
    (void)settimeofday(&tv, nullptr);
}

void adopt(bool known, int16_t offset) {
    portENTER_CRITICAL(&s_mux);
    s_retained.offset = offset;
    s_retained.known = known;
    s_retained.magic = kRetainedMagic;
    portEXIT_CRITICAL(&s_mux);
}

// "2025-12-13T11:30:00Z" for the log.
void formatIso(uint32_t utc, char* out, size_t n) {
    clockCodec::Civil c{};
    clockCodec::toCivil(utc, c);
    snprintf(out, n, "%04u-%02u-%02uT%02u:%02u:%02uZ", static_cast<unsigned>(c.year),
             static_cast<unsigned>(c.month), static_cast<unsigned>(c.day),
             static_cast<unsigned>(c.hour), static_cast<unsigned>(c.minute),
             static_cast<unsigned>(c.second));
}

void loadNvsOffset() {
    if (s_nvsLoaded) {
        return;
    }
    s_nvsLoaded = true;
    s_nvsHasOffset = false;
    Preferences prefs;
    if (!prefs.begin(cfg::CLOCK_NVS_NAMESPACE, /*readOnly=*/true)) {
        return;  // no namespace yet: no app has ever set this clock
    }
    if (prefs.isKey(cfg::CLOCK_NVS_KEY_OFFSET)) {
        s_nvsOffset = prefs.getShort(cfg::CLOCK_NVS_KEY_OFFSET, 0);
        s_nvsHasOffset = true;
    }
    prefs.end();
}

void persistOffset(int16_t offset) {
    loadNvsOffset();
    if (s_nvsHasOffset && s_nvsOffset == offset) {
        return;
    }
    Preferences prefs;
    if (!prefs.begin(cfg::CLOCK_NVS_NAMESPACE, /*readOnly=*/false)) {
        LOG_WARNING(TAG_SYS, "[CLOCK] cannot open NVS to persist the offset");
        return;
    }
    const bool ok = prefs.putShort(cfg::CLOCK_NVS_KEY_OFFSET, offset) == sizeof(int16_t);
    prefs.end();
    if (!ok) {
        LOG_WARNING(TAG_SYS, "[CLOCK] NVS offset write failed");
        return;
    }
    s_nvsHasOffset = true;
    s_nvsOffset = offset;
}

void persistRtc() {
#if defined(BOARD_WAVESHARE_POC)
    const State st = now();
    if (!st.known) {
        return;
    }
    clockCodec::Civil c{};
    clockCodec::toCivil(st.utc, c);
    const pocHardware::DateTime dt = {c.year, c.month, c.day, c.hour, c.minute, c.second};
    if (pocHardware::writeRtc(dt, c.weekday)) {
        LOG_INFO(TAG_SYS, "[CLOCK] RTC written");
    } else {
        // Runtime time stays valid; the next set (every connection) retries.
        LOG_WARNING(TAG_SYS, "[CLOCK] RTC write failed");
    }
#endif
}

}  // namespace

void initAtBoot() {
    if (s_retained.magic != kRetainedMagic) {
        s_retained = {kRetainedMagic, false, 0};
    }
    s_nvsLoaded = false;
    if (cfg::WAVESHARE_POC) {
        loadNvsOffset();
    }

    SeedInput in{};
    in.hasRtc = cfg::WAVESHARE_POC;
    in.rtc = pocHardware::RtcRead::BusError;
    in.nvsHasOffset = s_nvsHasOffset;
    in.nvsOffset = s_nvsOffset;
    in.retainedKnown = s_retained.known;
    in.retainedOffset = s_retained.offset;
    in.systemUtc = systemUtc();
#if defined(BOARD_WAVESHARE_POC)
    pocHardware::DateTime dt{};
    in.rtc = pocHardware::readRtcStatus(dt);
    if (in.rtc == pocHardware::RtcRead::Ok) {
        const clockCodec::Civil c = {dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second, 0};
        in.rtcUtc = clockCodec::fromCivil(c);
    }
#endif

    const SeedResult r = decideSeed(in);
    char iso[24] = {};
    if (in.hasRtc) {
        switch (in.rtc) {
            case pocHardware::RtcRead::Ok:
                if (r.source == SeedSource::Rtc) {
                    formatIso(r.utc, iso, sizeof(iso));
                    LOG_INFO(TAG_SYS, "[CLOCK] seeded from RTC %s", iso);
                } else if (!in.nvsHasOffset) {
                    LOG_INFO(TAG_SYS, "[CLOCK] RTC time not set by an app — unknown");
                } else {
                    LOG_WARNING(TAG_SYS, "[CLOCK] RTC time implausible — unknown");
                }
                break;
            case pocHardware::RtcRead::Stopped:
                LOG_WARNING(TAG_SYS, "[CLOCK] RTC oscillator stopped — unknown");
                break;
            case pocHardware::RtcRead::Invalid:
                LOG_WARNING(TAG_SYS, "[CLOCK] RTC registers invalid — unknown");
                break;
            case pocHardware::RtcRead::BusError:
            default:
                LOG_WARNING(TAG_SYS, "[CLOCK] RTC not answering on I2C — %s",
                            r.source == SeedSource::Retained ? "keeping retained time" : "unknown");
                break;
        }
    }

    switch (r.source) {
        case SeedSource::Rtc:
            setSystemTime(r.utc);
            adopt(true, r.offset);
            break;
        case SeedSource::Retained:
            adopt(true, r.offset);
            break;
        case SeedSource::Unknown:
        default:
            adopt(false, 0);
            break;
    }

    const State st = now();
    if (st.known) {
        formatIso(st.utc, iso, sizeof(iso));
        LOG_INFO(TAG_SYS, "[CLOCK] known %s offset %d", iso, static_cast<int>(st.offset));
    } else {
        LOG_INFO(TAG_SYS, "[CLOCK] unknown at boot");
    }
}

State now() {
    const uint32_t t = systemUtc();
    portENTER_CRITICAL(&s_mux);
    const bool known = s_retained.magic == kRetainedMagic && s_retained.known;
    const int16_t offset = s_retained.offset;
    portEXIT_CRITICAL(&s_mux);
    // Defensive: a "known" flag beside an implausible time (the RTC timer was
    // reset under us, or the clock ran past the contract window) is unknown.
    if (!known || !clockCodec::validUtc(t) || !clockCodec::validOffset(offset)) {
        return {false, 0, 0};
    }
    return {true, t, offset};
}

bool set(uint32_t utc, int16_t offset) {
    if (!clockCodec::validUtc(utc) || !clockCodec::validOffset(offset)) {
        return false;
    }
    setSystemTime(utc);
    adopt(true, offset);
    s_pendingOffset.store(offset);
    s_persistPending.store(true);
    LOG_INFO(TAG_SYS, "[CLOCK] set %lu offset %d", static_cast<unsigned long>(utc),
             static_cast<int>(offset));
    return true;
}

void tick() {
    if (!s_persistPending.exchange(false)) {
        return;
    }
    persistOffset(s_pendingOffset.load());
    persistRtc();
}

void flush() { tick(); }

}  // namespace wallClock
