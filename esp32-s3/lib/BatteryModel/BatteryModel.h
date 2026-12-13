#pragma once
#include <cstddef>
#include <cstdint>

namespace battery {
enum class State : uint8_t { Unknown, Unsupported, Charging, NotCharging, FullEstimated };
struct Snapshot {
    int16_t voltageMv;
    int16_t levelPct;
    State state;
};
struct Reading {
    bool valid;
    uint16_t voltageMv;
    bool charging;
};
// POD by design: retained across deep-sleep reset, never contains pointers.
struct Model {
    uint16_t samples[5];
    uint8_t count;
    uint8_t next;
    uint8_t chargeCount;
    bool lastCharge;
    bool candidate;
    bool full;
    uint16_t highMin;
    uint16_t highMax;
    uint32_t candidateSince;
};
Snapshot unknown();
Snapshot unsupported();
bool adcToMillivolts(uint16_t raw, uint16_t& mv);
uint8_t percent(uint16_t mv);
Snapshot observe(Model& model, Reading reading, uint32_t elapsedMs);
uint32_t pack(Snapshot snapshot);
Snapshot unpack(uint32_t packed);
const char* stateName(State state);
bool formatToken(Snapshot snapshot, char* out, size_t capacity);
bool formatJson(Snapshot snapshot, char* out, size_t capacity);
bool sleepWhite(Snapshot snapshot);
}  // namespace battery
