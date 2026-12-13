#pragma once
#include <cstdint>
namespace cooperativeWait {
using Pump = void (*)();
// Arduino millis returns unsigned long even where uint32_t is unsigned int.
using Now = unsigned long (*)();
using Delay = void (*)(uint32_t);
// Optional owner-checked pump, installed once during setup. No task/heap use.
void setPump(Pump pump);
void wait(uint32_t durationMs, Now now, Delay delay);
}  // namespace cooperativeWait
