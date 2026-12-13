#include "ClockCodec.h"
#include "WallClock.h"

// Pure: no Arduino, no I/O. Kept apart from WallClock.cpp so the decision table
// is testable on its own.
namespace wallClock {

SeedResult decideSeed(const SeedInput& in) {
    const SeedResult unknown = {SeedSource::Unknown, 0, 0};
    const bool retainedOk = in.retainedKnown && clockCodec::validUtc(in.systemUtc) &&
                            clockCodec::validOffset(in.retainedOffset);
    const SeedResult retained = {SeedSource::Retained, in.systemUtc, in.retainedOffset};

    if (!in.hasRtc) {
        return retainedOk ? retained : unknown;
    }
    switch (in.rtc) {
        case pocHardware::RtcRead::Ok:
            // The crystal beats the RC-clocked retained time, so a good RTC
            // read wins even when the retained time is also known.
            if (!clockCodec::validUtc(in.rtcUtc) || !in.nvsHasOffset ||
                !clockCodec::validOffset(in.nvsOffset)) {
                return unknown;
            }
            return {SeedSource::Rtc, in.rtcUtc, in.nvsOffset};
        case pocHardware::RtcRead::BusError:
            // No answer says nothing about the time: keep what survived.
            return retainedOk ? retained : unknown;
        case pocHardware::RtcRead::Stopped:
        case pocHardware::RtcRead::Invalid:
        default:
            // "Oscillator stopped => unknown", even if RTC memory disagrees.
            return unknown;
    }
}

}  // namespace wallClock
