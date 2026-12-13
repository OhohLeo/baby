#include "BatteryMonitor.h"

#include <atomic>
#include <type_traits>
#if defined(ARDUINO_ARCH_ESP32)
#include <esp_attr.h>
#else
#define RTC_DATA_ATTR
#endif
namespace batteryMonitor {
namespace {
struct Retained {
    uint32_t magic;
    battery::Model model;
    uint32_t elapsed;
};
static_assert(std::is_trivial<Retained>::value, "RTC history must have no global constructor");
static_assert(sizeof(Retained) <= 128, "RTC history budget exceeded");
RTC_DATA_ATTR Retained s_history;
constexpr uint32_t kMagic = 0x42415432;  // v2: bounded step evidence layout
std::atomic<uint32_t> s_cache{0};
std::atomic<bool> s_invalidate{false};
std::atomic<uint32_t> s_activeLoads{0};
bool s_supported = false, s_sampled = false;
uint32_t s_lastSample = 0, s_lastPublish = 0, s_previous = 0;
Reader s_reader = nullptr;
Publisher s_publisher = nullptr;
}  // namespace
void begin(bool supported, bool resetHistory, uint32_t sleepElapsed, Reader reader) {
    if (resetHistory || s_history.magic != kMagic) {
        s_history = {};
        s_history.magic = kMagic;
    }
    s_history.elapsed += sleepElapsed;
    s_supported = supported;
    s_reader = reader;
    s_sampled = false;
    s_lastSample = s_lastPublish = 0;
    s_cache.store(battery::pack(supported ? battery::unknown() : battery::unsupported()));
    s_previous = s_cache.load();
}
void setPublisher(Publisher publisher) { s_publisher = publisher; }
battery::Snapshot snapshot() { return battery::unpack(s_cache.load()); }
void loadChanged() { s_invalidate.store(true); }
void beginLoad() {
    s_activeLoads.fetch_add(1);
    loadChanged();
}
void endLoad() {
    uint32_t count = s_activeLoads.load();
    while (count != 0 && !s_activeLoads.compare_exchange_weak(count, count - 1)) {
    }
    loadChanged();
}
void tick(uint32_t nowMs, bool publish) {
    // Consume boundary invalidations even inside the normal one-second sample
    // interval: the caller may enter deep sleep immediately after this tick.
    const bool changed = s_invalidate.exchange(false);
    if (s_supported &&
        (changed || !s_sampled || static_cast<uint32_t>(nowMs - s_lastSample) >= 1000)) {
        if (s_sampled) s_history.elapsed += static_cast<uint32_t>(nowMs - s_lastSample);
        s_lastSample = nowMs;
        s_sampled = true;
        // Atomics may be written by Core 1 / network callbacks. Only this
        // loopTask path mutates the POD RTC record. Bulk loads inhibit proof,
        // but valid measurements remain available as numeric unknown snapshots.
        if (changed || s_activeLoads.load() != 0) {
            // Context invalidates C/N proof, not already established full.
            // A fresh raw reading revalidates the full-voltage hysteresis below.
            const bool full = s_history.model.full;
            s_history.model = {};
            s_history.model.full = full;
        }
        battery::Reading reading{};
        if (s_reader == nullptr || !s_reader(reading)) reading.valid = false;
        s_cache.store(battery::pack(battery::observe(s_history.model, reading, s_history.elapsed)));
    }
    const uint32_t current = s_cache.load();
    if (publish && s_publisher != nullptr &&
        ((current != s_previous && static_cast<uint32_t>(nowMs - s_lastPublish) >= 1000) ||
         static_cast<uint32_t>(nowMs - s_lastPublish) >= 10000)) {
        s_publisher(battery::unpack(current));
        s_previous = current;
        s_lastPublish = nowMs;
    }
}
}  // namespace batteryMonitor
