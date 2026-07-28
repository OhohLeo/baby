#ifndef RGB_LED_H
#define RGB_LED_H

#include <cstdint>

namespace rgbLed {

// Lifecycle visual the LED is currently painting. `Off` also covers the
// deep-sleep window: all channels at duty 0, `tick()` is a no-op. The blocking
// visuals (`BootFlash`, `SelfTestFail`, `SleepFade`) run inside `set()` /
// `fadeToSleep()` and use `delay()`; the non-blocking visuals
// (`BleAdvertising`, `CommandFlash`) are pumped by `tick()` and use `millis()`.
// See esp32_spec.md §4.4 for the blocking/non-blocking split.
enum class State : uint8_t {
    Off,             // all channels off (deep sleep, idle before advertising)
    BootFlash,       // blocking white power-on flash (setup only)
    SelfTestFail,    // blocking red blink (setup only, then halt)
    BleAdvertising,  // non-blocking blue blink, pumped by loop()
    BleConnected,    // solid blue
    CommandFlash,    // ~100 ms white flash, non-blocking, auto-reverts
    SleepFade,       // blocking magenta fade-out (pre-sleep path)
};

// Injectable time source so unit tests can drive a deterministic fake clock
// without real `delay()`. Defaults to `millis()` when null.
using NowFn = uint32_t (*)();

// Initialize the three LEDC channels and set the LED off. Called once from
// `setup()` before any other init that might log or run hardware. Logs a
// WARNING and disables the LED (subsequent calls are no-ops) if any
// `ledcSetup` / `ledcAttachPin` fails — the LED never blocks boot. Idempotent:
// a second call is a no-op once `s_inited` is true.
void init();

// Direct brightness setter (0..255 per channel). Honors common-anode vs
// common-cathode via the `RGB_LED_COMMON_ANODE` build flag. Safe to call
// before `init()` — becomes a no-op until init succeeds.
void setRGB(uint8_t r, uint8_t g, uint8_t b);

// Advance non-blocking animations. Call once per `loop()` iteration. Drives
// the `BleAdvertising` blue blink and the `CommandFlash` auto-revert. Returns
// immediately if the LED is not initialized/enabled.
void tick();

// Generic state transition. For the blocking visuals (`BootFlash`,
// `SelfTestFail`) this runs the blocking sequence inline and returns when it
// finishes. For the steady states (`Off`, `BleConnected`, `BleAdvertising`)
// it latches the state and writes the steady duty. `CommandFlash` and
// `SleepFade` are exposed via `flashCommand()` / `fadeToSleep()`; `set()`
// latches the state but does not run the blocking fade for `SleepFade`.
// No-op (returns immediately) when the LED is disabled.
void set(State next);

// Convenience: single ~100 ms white flash on a Command write. Latches the
// pre-flash state (`BleConnected` or `BleAdvertising`) so `tick()` can
// auto-revert to it when the flash ends. Covers PING-while-connected AND
// PING-during-advertising. No-op when the LED is disabled.
void flashCommand();

// BLE lifecycle convenience setters. `onBleConnected()` latches `BleConnected`
// (solid blue) and emits the §6 "rgb: BLE connected (solid blue)" log line.
// `onBleDisconnected()` returns to `BleAdvertising` (the caller is expected to
// have re-started advertising). `onBleAdvertisingStart()` latches
// `BleAdvertising`; `onBleAdvertisingStop()` is idempotent/no-op-safe for the
// teardown path.
void onBleConnected();
void onBleDisconnected();
void onBleAdvertisingStart();
void onBleAdvertisingStop();

// Pre-sleep: blocking magenta fade-out to off. Intended to run in the
// shutdown path (loop() never pumps during this). Emits the §6
// "rgb: magenta fade-out" log line once at the start. Internally ~255 ms
// total (51 steps × 5 ms). No-op when the LED is disabled.
void fadeToSleep();

// Test seam: returns the current `State`. Used by the Unity blinker test.
State stateForTest();

// Test seam: returns the last logical brightness triple written by
// `writeChannels()` (i.e. the intended LED output, before polarity flip is
// applied at the LEDC layer). Unit tests assert against this instead of
// `ledcRead()`, whose duty semantics differ between real hardware and the
// Wokwi LEDC emulation (it returns 0 after a 255 write, 256 instead of 255
// at full duty). With default common-cathode, the returned values equal the
// physical duties.
void dutiesForTest(uint8_t& r, uint8_t& g, uint8_t& b);

// Test seams (mirror the ButtonPress convention): inject a fake clock for
// determinism, force the next `init()` to fail (exercises the disabled-LED
// path without a separate `RGB_LED_FORCE_INIT_FAIL` build env), and restore
// production defaults (including the `s_inited` latch so a test can re-run
// `init()`).
void setNowFnForTest(NowFn fn);
void setForceInitFailForTest(bool forceFail);
void resetDefaultsForTest();

}  // namespace rgbLed

#endif  // RGB_LED_H