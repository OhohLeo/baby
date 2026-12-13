#pragma once
#include "BatteryModel.h"
namespace batteryMonitor {
using Reader = bool (*)(battery::Reading&);
using Publisher = void (*)(battery::Snapshot);
// Called once per boot before other services; sleepElapsed is zero on real user wakes.
void begin(bool supported, bool resetHistory, uint32_t sleepElapsed, Reader reader);
void setPublisher(Publisher publisher);
// Cross-task hooks only queue invalidation; tick alone writes retained history.
void loadChanged();
// Balanced boundaries for sustained capture/preview or bulk HTTP transfers.
// Overlapping loads inhibit trend evidence until the final load ends.
void beginLoad();
void endLoad();
void tick(uint32_t nowMs, bool publish);
battery::Snapshot snapshot();
}  // namespace batteryMonitor
