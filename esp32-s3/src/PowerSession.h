#pragma once

#include <Arduino.h>

#include "ButtonPress.h"
#include "Config.h"

// Awake-vs-asleep policy, and the physical/serial inputs that drive it.
//
// Owns the activity clock (`lastActivityMs`), the connectivity mode that
// selects which idle timeout applies, the deferred shutdown request, and every
// sequence that ends in `esp_deep_sleep_start()`. Nothing outside this module
// may sleep the device: `requestShutdown()` records the intent and loop()'s
// `processShutdownRequest()` runs it single-threaded on the next tick, so the
// "exactly once" guarantee is structural rather than mutex-based.
namespace power {

// Selects the idle timeout used by loop():
//   - ColdBoot       : not a button wake; existing connectivity behavior.
//   - PhotoWake      : short-press wake; photo captured, 5 min idle.
//   - LongPressWindow: long-press wake; 2 min BLE advertising window, anchored
//                      at the threshold-crossing instant.
// On ANY BLE write during LongPressWindow — PING included — the device promotes
// to PhotoWake for the rest of the session: the window bounds waiting for
// someone to connect, and ends when they do.
enum class ConnectivityMode : uint8_t {
    ColdBoot,
    PhotoWake,
    LongPressWindow,
};

// Deferred shutdown request set by BLE/HTTP command callbacks and consumed in
// loop(). Tearing radios down from inside a GATT write callback would free the
// BLE stack from its own callback (use-after-free), so the callbacks only
// record which shutdown was asked for.
enum class ShutdownRequest : uint8_t {
    None,
    TransferComplete,  // fast teardown, no GOING_TO_SLEEP (contract)
    SleepWithNotice,   // SLEEP command — emit GOING_TO_SLEEP first
};

// Defer the idle timeout — any proof the app is still there.
void noteActivity();
// Initializes the cache only; never opens communication services.
void beginBatteryMonitoring(bool resetHistory, uint32_t sleepElapsed = 0);
#if defined(BOARD_WAVESHARE_POC)
// First setup branch for timer wakes; returns only a real classified press.
buttonPress::PressPhase handleBatteryTimerWake();
// Recoverable critical startup halt: retain charging indication with services off.
void monitorAfterStartupFailure();
#endif

void requestShutdown(ShutdownRequest request);

void setConnectivityMode(ConnectivityMode mode);

// LongPressWindow → PhotoWake. A session that connected and proved itself once
// graduates to the full connectivity idle timeout, so it can never be slept out
// from under on a stale advertising-window deadline.
void promoteToPhotoWake(const char* reason);

// Anchor the advertising window on the long-press threshold-crossing instant,
// so a held press does not "consume" the window budget.
void anchorAdvertisingWindow();

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Classify the press that woke us from deep sleep. MUST run before any other
// init — see the call site at the top of setup().
buttonPress::PressPhase classifyWakePress();
#endif

// Block until the shutter button is released (sustained HIGH), so re-arming
// EXT1 does not immediately re-wake on a still-held button.
void waitForButtonRelease();

// Re-aim the task watchdog at loopTask for connectivity mode.
void configureWatchdogForConnectivity();

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Serve the button while the device is awake — EXT1 only fires from deep sleep.
void handleButtonWhileAwake();

// Bench escape: a `BLE_WINDOW` line on USB serial acts exactly like a physical
// long press; `USB_MSC_ON`/`USB_MSC_OFF` toggle SD sharing.
void handleSerialBenchWake();

// loop() pumps. Both may never return — they can end in deep sleep.
void processShutdownRequest();
void processIdleSleep();
#endif

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION
void simulateDeepSleep();
#endif

}  // namespace power
