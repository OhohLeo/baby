#pragma once
#include <atomic>
#include <cstdint>
namespace captureGate {
// One atomic admission/ownership word closes the request-vs-shutdown race.
// Result publication can clear InFlight while preview still owns Busy.
class Gate {
   public:
    bool tryAccept() {
        uint32_t expected = state_.load();
        do {
            if ((expected & (Closed | InFlight)) != 0) return false;
        } while (!state_.compare_exchange_weak(expected, expected | InFlight | Busy));
        return true;
    }
    void workerStarted() { state_.fetch_or(Busy); }
    void captureCompleted() { state_.fetch_and(~InFlight); }
    void workerFinished() { state_.fetch_and(~Busy); }
    bool inFlight() const { return (state_.load() & InFlight) != 0; }
    bool drained() const { return (state_.load() & (InFlight | Busy)) == 0; }
    bool closed() const { return (state_.load() & Closed) != 0; }
    void close() { state_.fetch_or(Closed); }

   private:
    static constexpr uint32_t Closed = 1U, InFlight = 2U, Busy = 4U;
    std::atomic<uint32_t> state_{0};
};
}  // namespace captureGate
