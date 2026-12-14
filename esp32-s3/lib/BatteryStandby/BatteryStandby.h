#pragma once
#include "BatteryModel.h"
namespace batteryStandby {
enum class Intent : uint8_t { None, Measuring, Short, Long };
struct Hooks {
    battery::Snapshot (*sample)();
    Intent (*button)();
    void (*wait)(uint32_t);
    void (*paint)(battery::Snapshot);
    void (*sleep)(bool white);
    uint32_t (*now)();
    // Minimum awake time for this sample; nullptr keeps the 1 s default.
    uint32_t (*minAwakeMs)(battery::Snapshot);  // omitted in brace init: nullptr
};
// Owns no service startup. Returns only a classified genuine user press, or
// None if the injected sleep hook returns (host tests); real sleep never returns.
Intent run(const Hooks& hooks);
struct Shutdown {
    bool (*drain)();
    void (*radios)();
    void (*logger)();
    bool (*storage)();
    bool (*camera)();
};
bool closeServices(const Shutdown& hooks);
}  // namespace batteryStandby
