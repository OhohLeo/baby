#include "BatteryStandby.h"
namespace batteryStandby {
Intent run(const Hooks& hooks) {
    const uint32_t started = hooks.now();
    uint32_t sampled = started;
    battery::Snapshot value = hooks.sample();
    hooks.paint(value);
    while (true) {
        const Intent press = hooks.button();
        if (press != Intent::None && press != Intent::Measuring) return press;
        const uint32_t current = hooks.now();
        if (static_cast<uint32_t>(current - sampled) >= 1000) {
            sampled = current;
            value = hooks.sample();
        }
        hooks.paint(value);
        const uint32_t hold = hooks.minAwakeMs != nullptr ? hooks.minAwakeMs(value) : 1000;
        if (static_cast<uint32_t>(current - started) >= hold &&
            value.state != battery::State::Charging && press != Intent::Measuring) {
            hooks.sleep(battery::sleepWhite(value));
            return Intent::None;
        }
        hooks.wait(10);
    }
}
bool closeServices(const Shutdown& hooks) {
    if (!hooks.drain()) return false;
    hooks.radios();
    hooks.logger();
    if (!hooks.storage()) return false;
    return hooks.camera();
}
}  // namespace batteryStandby
