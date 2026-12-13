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
Snapshot observe(Model& model, Reading reading, uint32_t elapsedMs) {
    if (!reading.valid || reading.voltageMv < 2500 || reading.voltageMv > 4500) {
        model = Model{};
        return unknown();
    }
    model.samples[model.next] = reading.voltageMv;
    model.next = (model.next + 1U) % 5U;
    if (model.count < 5) ++model.count;
    uint16_t sorted[5];
    std::copy(model.samples, model.samples + model.count, sorted);
    std::sort(sorted, sorted + model.count);
    const uint16_t mv = sorted[model.count / 2];
    if (model.chargeCount == 0 || reading.charging != model.lastCharge) {
        model.chargeCount = 1;
        model.lastCharge = reading.charging;
        model.candidate = false;
        model.full = false;
        return unknown();
    }
    model.chargeCount = 2;
    State state = State::NotCharging;
    if (reading.charging) {
        model.candidate = model.full = false;
        state = State::Charging;
    } else {
        if (model.full && mv < 4100) model.full = false;
        if (!model.full && mv >= 4150) {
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
                }
            }
        } else if (mv < 4150) {
            model.candidate = false;
        }
        if (model.full) state = State::FullEstimated;
    }
    return {static_cast<int16_t>(mv), static_cast<int16_t>(percent(mv)), state};
}
uint32_t pack(Snapshot snapshot) {
    const uint32_t state = static_cast<uint32_t>(snapshot.state);
    if (snapshot.state == State::Unknown || snapshot.state == State::Unsupported)
        return state << 20U;
    return static_cast<uint32_t>(snapshot.voltageMv) |
           (static_cast<uint32_t>(snapshot.levelPct) << 13U) | (state << 20U);
}
Snapshot unpack(uint32_t packed) {
    const State state = static_cast<State>((packed >> 20U) & 7U);
    if (state == State::Unsupported) return unsupported();
    if (state == State::Unknown) return unknown();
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
    if (snapshot.state == State::Unknown || snapshot.state == State::Unsupported) {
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
}  // namespace battery
