#include "BatteryModel.h"

#include <algorithm>
#include <cstdio>

namespace battery {
Snapshot unknown() { return {-1, -1, State::Unknown}; }
Snapshot unsupported() { return {-1, -1, State::Unsupported}; }
bool adcToMillivolts(uint16_t raw, uint16_t& mv) {
    if (raw > 1023) return false;
    const uint32_t result = (static_cast<uint32_t>(raw) * 9900U + 511U) / 1023U;
    if (result < 2500 || result > 4500) return false;
    mv = static_cast<uint16_t>(result);
    return true;
}
uint8_t percent(uint16_t mv) {
    constexpr uint16_t volts[] = {3300, 3600, 3700, 3800, 3900, 4000, 4100, 4200};
    constexpr uint8_t levels[] = {0, 10, 25, 45, 65, 80, 92, 100};
    if (mv <= volts[0]) return 0;
    for (size_t i = 1; i < sizeof(volts) / sizeof(volts[0]); ++i) {
        if (mv <= volts[i]) {
            return levels[i - 1] +
                   (mv - volts[i - 1]) * (levels[i] - levels[i - 1]) / (volts[i] - volts[i - 1]);
        }
    }
    return 100;
}
namespace {
// Provisional inference policy, not VBUS detection or calibrated charge current.
constexpr uint32_t kBucketMs = 3000;  // bench 2026-12-14: 5 s gave ~30 s latency
constexpr uint32_t kReferenceMs = 30000;
constexpr uint32_t kConfidenceMs = 90000;
constexpr uint32_t kLevelStepMs = 5000;  // displayed level moves at most 1 point per step
constexpr int kStepMv = 39;  // four nominal ADC counts; observed Wi-Fi noise ~20 mV
uint16_t median(const uint16_t* values, uint8_t count) {
    uint16_t sorted[5];
    std::copy(values, values + count, sorted);
    std::sort(sorted, sorted + count);
    return sorted[count / 2];
}
void finishBucket(Model& model, uint32_t now) {
    const uint16_t value = median(model.bucketSamples, model.bucketCount);
    if (model.previousCount == 2) {
        if (model.trendCount == 0) {
            model.trendReference = (model.previous[0] + model.previous[1]) / 2;
        }
        const int difference = static_cast<int>(value) - model.trendReference;
        const int8_t direction = difference >= kStepMv ? 1 : difference <= -kStepMv ? -1 : 0;
        if (direction != 0 && static_cast<uint32_t>(now - model.referenceSince) <= kReferenceMs) {
            if (direction != model.trendDirection) {
                model.trendDirection = direction;
                model.trendCount = 1;
            } else {
                ++model.trendCount;
            }
            if (model.trendCount >= 2) {
                // LOW cannot provide supporting charge evidence. A downward step
                // remains evidence of probable net discharge in either polarity.
                model.inferred = direction > 0 && model.lastCharge ? State::Charging
                                 : direction < 0                   ? State::NotCharging
                                                                   : State::Unknown;
                model.confident = model.inferred != State::Unknown;
                model.confidenceSince = now;
                if (model.inferred == State::Charging) {
                    model.full = false;
                    // The rise is the charger's IR/charge offset, not stored
                    // energy: keep the pre-plug level as a monotone floor.
                    model.plugContext = true;
                    model.riseStepMv = static_cast<uint16_t>(difference);
                    // A still-lagging smoothed level must not fall once charging.
                    model.floorLevel = percent(model.trendReference);
                    if (model.hasLevel)
                        model.floorLevel = std::max(model.floorLevel, model.shownLevel);
                } else if (model.inferred == State::NotCharging) {
                    model.plugContext = false;
                }
                // Re-anchor: a plateau must never refresh confidence in itself.
                model.previous[0] = model.previous[1] = value;
                model.referenceSince = now;
                model.trendCount = 0;
                model.trendDirection = 0;
            }
        } else {
            model.trendCount = 0;
            model.trendDirection = 0;
        }
    }
    if (model.trendCount == 0) {
        model.previous[0] = model.previous[1];
        model.previous[1] = value;
        if (model.previousCount < 2) ++model.previousCount;
        model.referenceSince = now;
    }
    model.bucketCount = model.bucketNext = 0;
    model.bucketSince = now;
}
bool hasValues(Snapshot value) {
    return value.voltageMv >= 2500 && value.voltageMv <= 4500 && value.levelPct >= 0 &&
           value.levelPct <= 100;
}
}  // namespace
Snapshot observe(Model& model, Reading reading, uint32_t elapsedMs) {
    if (!reading.valid || reading.voltageMv < 2500 || reading.voltageMv > 4500) {
        model = Model{};
        return unknown();
    }
    // Sparse timer observations are real samples. A long gap cannot stand in
    // for a stable measured plateau, full qualification, or a stale baseline.
    if (model.observed && static_cast<uint32_t>(elapsedMs - model.lastObservation) > 15000)
        model = Model{};
    if (!model.observed) {
        model.observed = true;
        model.bucketSince = elapsedMs;
    }
    model.lastObservation = elapsedMs;
    if (model.bucketCount != 0 && static_cast<uint32_t>(elapsedMs - model.bucketSince) >= kBucketMs)
        finishBucket(model, elapsedMs);
    model.bucketSamples[model.bucketNext] = reading.voltageMv;
    model.bucketNext = (model.bucketNext + 1U) % 5U;
    if (model.bucketCount < 5) ++model.bucketCount;
    model.samples[model.next] = reading.voltageMv;
    model.next = (model.next + 1U) % 5U;
    if (model.count < 5) ++model.count;
    const uint16_t mv = median(model.samples, model.count);
    if (model.chargeCount == 0 || reading.charging != model.lastCharge) {
        model.chargeCount = 1;
        model.lastCharge = reading.charging;
        model.candidate = false;
    } else {
        model.chargeCount = 2;
    }
    if (model.confident &&
        static_cast<uint32_t>(elapsedMs - model.confidenceSince) >= kConfidenceMs)
        model.confident = false;
    if (model.full && mv < 4100) model.full = false;
    if (model.chargeCount >= 2 && !model.lastCharge && !model.full && mv >= 4150) {
        if (!model.candidate) {
            model.candidate = true;
            model.candidateSince = elapsedMs;
            model.highMin = model.highMax = mv;
        } else {
            model.highMin = std::min(model.highMin, mv);
            model.highMax = std::max(model.highMax, mv);
            if (model.highMax - model.highMin > 30) {
                model.candidateSince = elapsedMs;
                model.highMin = model.highMax = mv;
            } else if (static_cast<uint32_t>(elapsedMs - model.candidateSince) >= 30000) {
                model.full = true;
                model.confident = false;
            }
        }
    } else if (mv < 4150 || model.lastCharge) {
        model.candidate = false;
    }
    uint8_t target = percent(mv);
    if (model.plugContext) {
        const uint16_t compensated = mv > model.riseStepMv ? mv - model.riseStepMv : 0;
        target = std::max(model.floorLevel, percent(compensated));
        model.floorLevel = target;
    }
    if (!model.hasLevel) {
        model.hasLevel = true;
        model.shownLevel = target;
        model.levelSince = elapsedMs;
    } else if (model.shownLevel == target) {
        model.levelSince = elapsedMs;
    } else if (static_cast<uint32_t>(elapsedMs - model.levelSince) >= kLevelStepMs) {
        model.shownLevel += model.shownLevel < target ? 1 : -1;
        model.levelSince = elapsedMs;
    }
    // Probable charge holds while the plug context is not disproved by a
    // qualified fall (or a fresh wake); C/N confidence alone expires.
    const State state = model.full                                       ? State::FullEstimated
                        : model.confident                                ? model.inferred
                        : model.plugContext ? State::Charging
                                            : State::Unknown;
    return {static_cast<int16_t>(mv), static_cast<int16_t>(model.shownLevel), state};
}
void clearEvidence(Model& model) {
    // Load changes void trend proof only; estimates and level context persist.
    Model kept{};
    kept.full = model.full;
    kept.plugContext = model.plugContext;
    kept.riseStepMv = model.riseStepMv;
    kept.floorLevel = model.floorLevel;
    kept.hasLevel = model.hasLevel;
    kept.shownLevel = model.shownLevel;
    kept.levelSince = model.levelSince;
    model = kept;
}
uint32_t pack(Snapshot snapshot) {
    const uint32_t state = static_cast<uint32_t>(snapshot.state);
    if (snapshot.state == State::Unsupported || !hasValues(snapshot)) return state << 20U;
    return static_cast<uint32_t>(snapshot.voltageMv) |
           (static_cast<uint32_t>(snapshot.levelPct) << 13U) | (state << 20U);
}
Snapshot unpack(uint32_t packed) {
    const State state = static_cast<State>((packed >> 20U) & 7U);
    if (state == State::Unsupported) return unsupported();
    if (state == State::Unknown && (packed & 8191U) == 0) return unknown();
    return {static_cast<int16_t>(packed & 8191U), static_cast<int16_t>((packed >> 13U) & 127U),
            state};
}
const char* stateName(State state) {
    switch (state) {
        case State::Charging:
            return "charging";
        case State::NotCharging:
            return "not_charging";
        case State::FullEstimated:
            return "full_estimated";
        case State::Unsupported:
            return "unsupported";
        default:
            return "unknown";
    }
}
bool formatToken(Snapshot snapshot, char* out, size_t capacity) {
    if (out == nullptr || capacity == 0) return false;
    constexpr char codes[] = {'U', 'X', 'C', 'N', 'F'};
    const size_t index = static_cast<size_t>(snapshot.state);
    if (index >= sizeof(codes)) return false;
    const int size = snprintf(out, capacity, "BATTERY:%d,%d,%c", snapshot.voltageMv,
                              snapshot.levelPct, codes[index]);
    return size > 0 && static_cast<size_t>(size) < capacity;
}
bool formatJson(Snapshot snapshot, char* out, size_t capacity) {
    if (out == nullptr || capacity == 0) return false;
    int size = 0;
    if (snapshot.state == State::Unsupported || !hasValues(snapshot)) {
        size = snprintf(
            out, capacity,
            "{\"supported\":%s,\"voltage_mv\":null,\"level_pct\":null,\"charge_state\":\"%s\"}",
            snapshot.state == State::Unsupported ? "false" : "true", stateName(snapshot.state));
    } else {
        size = snprintf(
            out, capacity,
            "{\"supported\":true,\"voltage_mv\":%d,\"level_pct\":%d,\"charge_state\":\"%s\"}",
            snapshot.voltageMv, snapshot.levelPct, stateName(snapshot.state));
    }
    return size > 0 && static_cast<size_t>(size) < capacity;
}
bool sleepWhite(Snapshot snapshot) { return snapshot.state == State::FullEstimated; }
Cue ledCue(Snapshot snapshot) {
    if (snapshot.state == State::Charging) return Cue::Charging;
    if (snapshot.state == State::Unsupported || snapshot.levelPct < 0) return Cue::None;
    return snapshot.levelPct < kLowLevelPct ? Cue::Low : Cue::None;
}
}  // namespace battery
