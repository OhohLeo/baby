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
// Fixed, POD history. A digital HIGH is ambiguous without voltage evidence.
struct Model {
    uint16_t samples[5];
    uint16_t bucketSamples[5];
    uint16_t previous[2];
    uint16_t trendReference;
    uint16_t highMin;
    uint16_t highMax;
    uint16_t riseStepMv;
    uint16_t climbHighMv;
    uint32_t lastObservation;
    uint32_t bucketSince;
    uint32_t referenceSince;
    uint32_t confidenceSince;
    uint32_t candidateSince;
    uint32_t levelSince;
    uint32_t lastClimbAt;
    uint8_t count;
    uint8_t next;
    uint8_t bucketCount;
    uint8_t bucketNext;
    uint8_t previousCount;
    uint8_t chargeCount;
    uint8_t trendCount;
    uint8_t floorLevel;
    uint8_t shownLevel;
    int8_t trendDirection;
    State inferred;
    bool observed;
    bool lastCharge;
    bool candidate;
    bool full;
    bool confident;
    bool hasLevel;
    bool plugContext;
};
Snapshot unknown();
Snapshot unsupported();
bool adcToMillivolts(uint16_t raw, uint16_t& mv);
uint8_t percent(uint16_t mv);
Snapshot observe(Model& model, Reading reading, uint32_t elapsedMs);
// Clears trend proof for a load change; keeps full/level context.
void clearEvidence(Model& model);
uint32_t pack(Snapshot snapshot);
Snapshot unpack(uint32_t packed);
const char* stateName(State state);
bool formatToken(Snapshot snapshot, char* out, size_t capacity);
bool formatJson(Snapshot snapshot, char* out, size_t capacity);
bool sleepWhite(Snapshot snapshot);
// RGB cue drawn as a brief pulse over the connection colour.
enum class Cue : uint8_t { None, Charging, Low };
constexpr int16_t kLowLevelPct = 15;
Cue ledCue(Snapshot snapshot);
}  // namespace battery
