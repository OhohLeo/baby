#include "CooperativeWait.h"

#include <algorithm>
#include <atomic>
namespace cooperativeWait {
namespace {
std::atomic<Pump> s_pump{nullptr};
std::atomic_flag s_pumping = ATOMIC_FLAG_INIT;
void pump() {
    const Pump callback = s_pump.load();
    if (callback != nullptr && !s_pumping.test_and_set()) {
        callback();
        s_pumping.clear();
    }
}
}  // namespace
void setPump(Pump callback) { s_pump.store(callback); }
void wait(uint32_t durationMs, Now now, Delay delay) {
    const uint32_t start = now();
    pump();
    while (static_cast<uint32_t>(now() - start) < durationMs) {
        delay(std::min<uint32_t>(10, durationMs - static_cast<uint32_t>(now() - start)));
        pump();
    }
}
}  // namespace cooperativeWait
