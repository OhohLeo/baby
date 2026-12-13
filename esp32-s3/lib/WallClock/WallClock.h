#pragma once

#include <cstdint>

#include "PocHardware.h"

// The device wall clock (features/2026-12-13-1137-cfb2f3e2-rtc-photo-time).
//
// ONE runtime clock: the libc system time. settimeofday()/time() is the only
// thing read at runtime (capture, GET /clock, GET_CLOCK). The PCF85063A on the
// Waveshare POC is used only to SEED that clock at boot and to PERSIST it after
// a set — capture never touches I2C.
//
// What "known" means, and where it lives:
//   - An RTC-memory block (`known` + the UTC offset) that survives deep sleep
//     and software resets and is discarded on power-on (magic check). That is
//     exactly the contract's "lost when power is removed" on boards without a
//     battery-backed RTC; IDF keeps the system time on the RTC timer across
//     the same events (CONFIG_ESP_TIME_FUNCS_USE_RTC_TIMER).
//   - On the POC, the RTC itself, trusted only when the NVS offset key exists —
//     that key is written only by an accepted set, so a factory-set RTC that no
//     app ever handed a time to still reads as unknown.
//
// Threading: now() and set() are safe from any task (NimBLE host, AsyncTCP,
// Core-1 capture, loopTask) and do no I/O. The NVS and RTC writes a set implies
// are DEFERRED to tick() on loopTask; flush() runs them synchronously on the
// way into deep sleep so a set followed by an immediate sleep is not lost.
namespace wallClock {

struct State {
    bool known;
    uint32_t utc;    // valid only when known
    int16_t offset;  // minutes east of UTC; valid only when known
};

// setup(), single-threaded, after the POC I2C init and before camera::init()
// and the wake-path capture.
void initAtBoot();

State now();

// Validate and adopt. False — and nothing changes — when either value is
// outside the contract range.
bool set(uint32_t utc, int16_t offset);

// loopTask: perform the deferred NVS / RTC writes, if a set is pending.
void tick();
// Shutdown path: tick() synchronously, while I2C and NVS are still up.
void flush();

// --- PURE boot-seeding policy (esp32_spec.md §4.4), exposed for the tests ---

struct SeedInput {
    bool hasRtc;               // a battery-backed RTC is fitted (POC)
    pocHardware::RtcRead rtc;  // its read outcome (ignored when !hasRtc)
    uint32_t rtcUtc;           // the RTC time as epoch seconds, 0 if not a date
    bool nvsHasOffset;         // an app has set this clock since the NVS was erased
    int16_t nvsOffset;
    bool retainedKnown;  // RTC-memory block survived (deep sleep / soft reset)
    int16_t retainedOffset;
    uint32_t systemUtc;  // time() right now
};

enum class SeedSource : uint8_t {
    Rtc,       // seeded from the RTC: set the system time to rtcUtc
    Retained,  // keep the retained system time
    Unknown,   // nothing trustworthy
};

struct SeedResult {
    SeedSource source;
    uint32_t utc;    // Rtc: the time to set; Retained: the current time
    int16_t offset;  // when source != Unknown
};

SeedResult decideSeed(const SeedInput& in);

}  // namespace wallClock
