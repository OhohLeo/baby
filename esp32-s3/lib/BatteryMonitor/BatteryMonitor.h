#pragma once
#include "BatteryModel.h"
namespace batteryMonitor {
using Reader = bool (*)(battery::Reading&);
using Publisher = void (*)(battery::Snapshot);
// Called once per boot before other services; sleepElapsed is zero on real user wakes.
void begin(bool supported, bool resetHistory, uint32_t sleepElapsed, Reader reader);
void setPublisher(Publisher publisher);
void tick(uint32_t nowMs, bool publish);
battery::Snapshot snapshot();
}  // namespace batteryMonitor
