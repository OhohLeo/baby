#include "PowerSession.h"

#include <freertos/FreeRTOS.h>

#include <atomic>

#include "BatteryMonitor.h"
#include "BatteryStandby.h"
#include "BleConnectivity.h"
#include "CameraHandler.h"
#include "CaptureService.h"
#include "CommandSurface.h"
#include "CooperativeWait.h"
#include "DeepSleep.h"
#include "EventBus.h"
#include "HttpServer.h"
#include "Logger.h"
#include "MdnsManager.h"
#include "PocHardware.h"
#include "RgbLed.h"
#include "Storage.h"
#include "Transport.h"
#include "USBMscManager.h"
#include "WallClock.h"
#include "WifiManager.h"
#include "driver/rtc_io.h"
#include "esp_sleep.h"
#include "esp_task_wdt.h"

namespace power {

static constexpr gpio_num_t BUTTON_GPIO = static_cast<gpio_num_t>(cfg::ButtonPins::BUTTON);

// Connectivity mode keeps the device awake to serve BLE provisioning + HTTP.
// `s_shutdownRequest` is set from the BLE write callbacks (TRANSFER_COMPLETE,
// SLEEP) and consumed in loop(), so the BLE stack is never torn down from
// inside its own callback. `lastActivityMs` drives the idle-timeout deep sleep.
// (Both enums are declared in PowerSession.h — see there for the mode/notice
// semantics.)
// std::atomic, not volatile: POST /sleep now records this from the AsyncTCP task
// on Core 1 while loop() consumes it on Core 0. Same argument as
// transport::s_activeTransport — volatile stops the compiler caching the value,
// it does not stop a torn or reordered cross-core store.
static std::atomic<ShutdownRequest> s_shutdownRequest{ShutdownRequest::None};
static volatile uint32_t lastActivityMs = 0;
static ConnectivityMode s_connectivityMode = ConnectivityMode::ColdBoot;
static uint32_t s_modeStartMs = 0;
#if defined(BOARD_WAVESHARE_POC)
constexpr uint32_t kBatteryProbeIntervalMs = 30000;
constexpr uint32_t kLowBreathEveryProbes = 4;  // ~2 min between low-battery breaths
constexpr uint32_t kLowBreathAwakeMs = 1600;   // one full 1.5 s breath
RTC_DATA_ATTR uint32_t s_batterySleepMs = kBatteryProbeIntervalMs;
RTC_DATA_ATTR uint32_t s_batteryProbeCount = 0;
#endif

static bool readBattery(battery::Reading& reading) {
    reading.valid = pocHardware::readBattery(reading.voltageMv, reading.charging);
    return reading.valid;
}
void beginBatteryMonitoring(bool resetHistory, uint32_t sleepElapsed) {
    batteryMonitor::begin(cfg::WAVESHARE_POC, resetHistory, sleepElapsed, readBattery);
    batteryMonitor::tick(millis(), false);
}

// Awake-path button state (see handleButtonWhileAwake). `s_buttonArmed` marks a
// press being measured; `s_awaitButtonRelease` blanks the pad after a press has
// been classified so a still-held button cannot immediately re-fire.
static bool s_buttonArmed = false;
static bool s_awaitButtonRelease = false;

bool buttonHeld() {
#if defined(BOARD_WAVESHARE_POC)
    return pocHardware::buttonHeld();
#else
    return digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW;
#endif
}

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Classify the press that woke us from deep sleep. MUST run before any other
// init — see the call site at the top of setup(). Two hazards this guards
// against, both of which silently disabled photo capture:
//
//  1. The pad is still muxed to the RTC IO peripheral on wake. EXT1 arming
//     (ext1_wakeup_prepare) calls rtc_gpio_init() on the button GPIO, and we
//     keep ESP_PD_DOMAIN_RTC_PERIPH powered in configureExt1Wakeup() so that
//     mux survives the sleep. While a pad is RTC-muxed its digital input path
//     is disconnected and digitalRead() returns a constant LOW, which reads as
//     an infinite hold — every wake would classify as Long and skip capture.
//     Hand the pad back to the GPIO matrix before the first digitalRead().
//  2. The button may already be released when we look. A short press lasts a
//     few hundred ms; anything that runs after Serial/BLE/Wi-Fi/camera init is
//     far too late to observe it. Released == Short by definition (a long
//     press would still be held), and returning early is also what keeps us
//     out of an endless poll loop: poll() never leaves Idle once begin(false)
//     has left the state machine there.
// NOLINTNEXTLINE(modernize-use-trailing-return-type)
buttonPress::PressPhase classifyWakePress() {
    rtc_gpio_deinit(BUTTON_GPIO);
#if defined(BOARD_WAVESHARE_POC)
    // Restore the shared I2C bus and direct shutter GPIO after deep sleep.
    (void)pocHardware::init();
#else
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);
#endif

    if (!buttonHeld()) {
        return buttonPress::PressPhase::Short;
    }

    buttonPress::begin(/*held=*/true);
    buttonPress::PressPhase phase = buttonPress::PressPhase::Idle;
    while (phase == buttonPress::PressPhase::Idle) {
        cooperativeWait::wait(cfg::BUTTON_DEBOUNCE_MS, millis, delay);
        phase = buttonPress::poll(buttonHeld());
    }
    buttonPress::reset();
    return phase;
}
#endif

// Block until the shutter button is released (sustained HIGH). Without this we
// re-arm EXT1 (ANY_LOW) and call esp_deep_sleep_start() while the button is
// still pressed, so it wakes again immediately — capturing photos in a loop for
// as long as the button is held.
// cppcheck-suppress unusedFunction
void waitForButtonRelease() {
#if !defined(BOARD_WAVESHARE_POC)
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);
#endif
    constexpr int RELEASE_STABLE_MS = 50;  // debounce: require a steady release
    int stableMs = 0;
    while (stableMs < RELEASE_STABLE_MS) {
        stableMs = !buttonHeld() ? stableMs + 10 : 0;
        cooperativeWait::wait(10, millis, delay);
    }
    LOG_INFO(TAG_SYS, "Button released");
}

// cppcheck-suppress unusedFunction
void configureExt1Wakeup() {
#if defined(BOARD_WAVESHARE_POC)
    if (!pocHardware::prepareButtonWakeReturn()) {
        LOG_ERROR(TAG_SYS, "Could not hold EYESPI DC button return low for deep sleep");
    }
#endif
    rtc_gpio_pullup_en(BUTTON_GPIO);
    rtc_gpio_pulldown_dis(BUTTON_GPIO);
    // Keep the RTC peripherals powered through deep sleep so the internal
    // pull-up above stays active; otherwise the button GPIO can float low and
    // re-trigger ANY_LOW the instant we sleep. Costs a little sleep current.
    esp_sleep_pd_config(ESP_PD_DOMAIN_RTC_PERIPH, ESP_PD_OPTION_ON);
    esp_sleep_enable_ext1_wakeup(deepsleep::BUTTON_PIN_BITMASK, ESP_EXT1_WAKEUP_ANY_LOW);
    LOG_INFO(TAG_SYS, "EXT1 wakeup configured on GPIO %u", cfg::ButtonPins::BUTTON);
}

// Re-aim the task watchdog for connectivity mode instead of switching it off.
//
// The problem it was originally added for is real: the TWDT watches IDLE0 by
// default, and with loopTask pinned to Core 0 a busy loop starves IDLE0 and
// panics on the *idle* task — a false positive that says nothing useful. But
// disabling the TWDT outright removes the only recovery the device has, and
// this firmware has several genuinely blocking waits (the SD bus lock, the
// Core-1 capture rendezvous, the logger flush). With the watchdog gone, one
// wedged SD op leaves the device awake and unreachable, draining the battery,
// until someone power-cycles it — strictly worse than a panic-reboot into a
// clean boot.
//
// So: drop the idle-task subscriptions (kills the false positive), keep the
// TWDT armed, and subscribe loopTask — the task whose wedging actually
// matters. loop() feeds it every iteration; the shutdown path unsubscribes
// before deep sleep. `esp_task_wdt_init` on an already-initialised TWDT
// updates the timeout in place, which is how the 5 s sdkconfig default is
// widened to the connectivity-loop budget.
// cppcheck-suppress unusedFunction
void configureWatchdogForConnectivity() {
#if !CONFIG_FREERTOS_UNICORE
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandleForCPU(0));
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandleForCPU(1));
#else
    (void)esp_task_wdt_delete(xTaskGetIdleTaskHandle());
#endif

    const esp_err_t initErr = esp_task_wdt_init(cfg::LOOP_TASK_WDT_TIMEOUT_S, /*panic=*/true);
    if (initErr != ESP_OK) {
        LOG_WARNING(TAG_SYS, "Watchdog reconfigure failed (%d)", static_cast<int>(initErr));
        return;
    }
    const esp_err_t addErr = esp_task_wdt_add(nullptr);  // loopTask
    if (addErr != ESP_OK) {
        LOG_WARNING(TAG_SYS, "Watchdog could not subscribe loopTask (%d)",
                    static_cast<int>(addErr));
        return;
    }
    LOG_INFO(TAG_SYS, "Watchdog armed on loopTask (%lu s, idle tasks unsubscribed)",
             static_cast<unsigned long>(cfg::LOOP_TASK_WDT_TIMEOUT_S));
}

// Release the watchdog before a teardown that legitimately blocks past the
// budget and ends in deep sleep (from which there is nothing to recover).
// cppcheck-suppress unusedFunction
void releaseWatchdogForShutdown() {
    (void)esp_task_wdt_delete(nullptr);
    (void)esp_task_wdt_deinit();
}

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION
void simulateDeepSleep() {
    rgbLed::fadeToSleep();  // sim shows the magenta fade too (esp32_spec.md §4.5.11)
    // Symmetry with shutdownRadiosAndDeepSleep(). The sim can never receive a
    // set (no BLE central, no reachable HTTP), so this is always a no-op here.
    wallClock::flush();
    LOG_INFO(TAG_SYS, "Entering deep sleep");
#if LOG_ENABLE_FILE
    logger::shutdown();
#endif
    Serial.flush();
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);
    while (digitalRead(static_cast<int>(BUTTON_GPIO)) == HIGH) {
        cooperativeWait::wait(10, millis, delay);
    }
}
#else
void enterDeepSleep(bool initialProbe = true) {
    // Arm the wake source HERE, not at the call sites: EXT1 config lives in
    // ordinary RAM and is wiped by every deep-sleep reset, so a sleep entered
    // without re-arming leaves the device button-dead until a power cycle.
    // Folding the arm into the one function that actually sleeps makes that
    // mistake impossible to reintroduce.
    configureExt1Wakeup();
#if defined(BOARD_WAVESHARE_POC)
    // User decision 2026-12-14: short measurement-only wakes every 30 s, the
    // only software way to see a replug or a low battery during sleep.
    s_batterySleepMs = initialProbe ? 1 : kBatteryProbeIntervalMs;
    if (esp_sleep_enable_timer_wakeup(static_cast<uint64_t>(s_batterySleepMs) * 1000ULL) !=
        ESP_OK) {
        LOG_WARNING(TAG_SYS, "battery: timer wake configuration failed");
    }
#else
    (void)initialProbe;
#endif
    LOG_INFO(TAG_SYS, "Entering deep sleep");
#if LOG_ENABLE_FILE
    logger::shutdown();
#endif
    Serial.flush();
    esp_deep_sleep_start();
}
#endif

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
#if defined(BOARD_WAVESHARE_POC)
namespace {
bool s_monitorPwm = false;
bool s_monitorButtonArmed = false;
battery::Snapshot probeBattery() {
    batteryMonitor::tick(millis(), false);
    return batteryMonitor::snapshot();
}
batteryStandby::Intent probeButton() {
    const bool held = pocHardware::buttonHeld();
    if (!s_monitorButtonArmed) {
        if (!held) return batteryStandby::Intent::None;
        buttonPress::begin(true);
        s_monitorButtonArmed = true;
    }
    const auto phase = buttonPress::poll(held);
    if (phase == buttonPress::PressPhase::Idle) return batteryStandby::Intent::Measuring;
    buttonPress::reset();
    s_monitorButtonArmed = false;
    return phase == buttonPress::PressPhase::Long ? batteryStandby::Intent::Long
                                                  : batteryStandby::Intent::Short;
}
bool lowBreathDue(battery::Snapshot value) {
    return battery::ledCue(value) == battery::Cue::Low &&
           s_batteryProbeCount % kLowBreathEveryProbes == 0;
}
uint32_t probeAwakeMs(battery::Snapshot value) {
    // One measurement per probe; the RTC history carries the trend.
    return lowBreathDue(value) ? kLowBreathAwakeMs : 0;
}
void paintBattery(battery::Snapshot value) {
    if ((value.state == battery::State::Charging || lowBreathDue(value)) && !s_monitorPwm) {
        rgbLed::init();
        s_monitorPwm = true;
    }
    if (s_monitorPwm) {
        rgbLed::setBatteryCue(battery::ledCue(value));
        rgbLed::tick();
    }
    // Otherwise leave the LED pads untouched: they are still held dark from
    // the previous sleep. Reconfiguring them on every 30 s probe glitched the
    // common-anode module (brief magenta flashes, bench 2026-12-14).
}
void sleepBattery(bool /*white*/) {
    // Re-hold dark only if this probe actually drove the LED.
    if (s_monitorPwm) rgbLed::prepareForSleep(false);
    enterDeepSleep(false);
}
uint32_t monitorNow() { return millis(); }
}  // namespace
buttonPress::PressPhase handleBatteryTimerWake() {
    // No camera, logger, SD, USB MSC, operational boot count or radio startup.
    (void)rtc_gpio_deinit(BUTTON_GPIO);
    (void)pocHardware::init();
    beginBatteryMonitoring(false, s_batterySleepMs);
    ++s_batteryProbeCount;
    const batteryStandby::Hooks hooks{probeBattery, probeButton, delay,       paintBattery,
                                      sleepBattery, monitorNow,  probeAwakeMs};
    while (true) {
        const auto intent = batteryStandby::run(hooks);
        if (intent == batteryStandby::Intent::Long) return buttonPress::PressPhase::Long;
        if (intent == batteryStandby::Intent::Short) return buttonPress::PressPhase::Short;
        // A sleep hook cannot return on the board. Even if it ever does,
        // never reinterpret a timer-only probe as a shutter press.
    }
}
#endif

// Shared long-press action, also reachable from the serial bench escape
// below: open/renew the BLE advertising window, or — when a Wi-Fi transport
// is active — force Low energy through the same internal path as
// `POST /bluetooth` (exclusivity invariant: a bare
// startAdvertising() would no-op against a deinit'd stack and leave a mixed
// state). Safe from loopTask only — the same context the HTTP handler calls
// it from; the NimBLE host task must not queue Wi-Fi work directly.
static void openBleWindowOrForceLow(const char* origin) {
    if (transport::isWifiTransport()) {
        LOG_INFO(TAG_SYS, "%s: forcing Low energy (BLE) from %s", origin,
                 transport::activeTransportKind());
        const httpServer::TransportSwitchOutcome outcome =
            commands::handleTransportSwitchRequest("ble");
        if (outcome != httpServer::TransportSwitchOutcome::Switching) {
            // Busy (capture/upload/switch in flight) — rejected without
            // aborting the in-flight work, same contract as HTTP/BLE.
            LOG_WARNING(TAG_SYS, "%s: switch to BLE rejected (outcome=%d)", origin,
                        static_cast<int>(outcome));
        }
    } else {
        // Same intent as the long-press boot-policy skip in setup(): the user
        // (button or bench serial) explicitly asked for BLE, so cancel any
        // queued/in-flight boot Wi-Fi work — letting a boot rejoin finish
        // would tear BLE down seconds later (finalizeWifiBringUp) and defeat
        // the escape hatch. Mirrors the PendingSwitch::BleWaiting entry
        // sequence (minus the HTTP/mDNS stop — no Wi-Fi transport is up yet).
        if (transport::wifiWorkPendingOrActive()) {
            LOG_INFO(TAG_SYS, "%s: cancelling queued boot Wi-Fi work (BLE requested)", origin);
            transport::cancelPendingWifiWork();
        }
        if (bleConnectivity::isAdvertising()) {
            LOG_INFO(TAG_BLE, "%s: BLE already advertising, nothing to do", origin);
        } else {
            LOG_INFO(TAG_BLE, "%s: starting BLE advertising", origin);
            bleConnectivity::startAdvertising();
            rgbLed::onBleAdvertisingStart();  // LED → advertising blink (§4.5.3)
        }
    }
    // Re-anchor the window so the user gets a full budget from this press.
    // Only meaningful in LongPressWindow mode; the ColdBoot / PhotoWake
    // idle timeout is longer and must not be shortened by a long press.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        s_modeStartMs = millis();
    }
}

// Bench escape: a `BLE_WINDOW` line on the USB serial acts exactly like a
// physical long press. Host-driven e2e (bleak / tests.sh) needs the device
// advertising without an operator: a DTR/RTS toggle resets even a
// deep-sleeping board into cold boot (which stays awake for IDLE_TIMEOUT_MS
// but never advertises on its own), and this token then opens the window.
// Line-oriented, bounded buffer, unknown lines discarded silently — the
// port also carries humans typing and log followers.
void handleSerialBenchWake() {
    static char buf[16];
    static size_t len = 0;
    while (Serial.available() > 0) {
        const char c = static_cast<char>(Serial.read());
        if (c == '\n' || c == '\r') {
            buf[len] = '\0';
            const bool match = strcmp(buf, "BLE_WINDOW") == 0;
            // Hot toggle for USB MSC sharing, on the same line-oriented channel.
            // Deliberately not a BLE opcode or an HTTP route: both are governed
            // by /contracts, and this feature adds no contract surface.
            const bool mscOn = strcmp(buf, "USB_MSC_ON") == 0;
            const bool mscOff = strcmp(buf, "USB_MSC_OFF") == 0;
            len = 0;
            if (match) {
                LOG_INFO(TAG_SYS, "Serial bench wake: BLE_WINDOW received");
                openBleWindowOrForceLow("Serial bench wake");
                lastActivityMs = millis();
            } else if (mscOn || mscOff) {
                // Only the flag flips here; usbMsc::update() in loop() performs
                // the actual handover on this same task.
                usbMsc::setMscAllowed(mscOn);
                lastActivityMs = millis();
            }
        } else if (len < sizeof(buf) - 1) {
            buf[len++] = c;
        } else {
            len = 0;  // overlong line: discard until the next terminator
        }
    }
}

// Serve the button while the device is awake. EXT1 only fires from deep sleep,
// so without this the button is dead for the whole IDLE_TIMEOUT_MS window that
// follows every wake — press #1 works, presses #2..n do nothing until the
// device sleeps again.
//
// Non-blocking by construction: buttonPress::poll() is millis()-based, so
// calling it once per loop() iteration keeps HTTP being served instead of
// spinning like the wake-path classifier does.
//   short press -> capture a photo
//   long press  -> force Low energy: when a Wi-Fi transport is active, run the
//                  same switch-to-BLE path as `POST /bluetooth`
//                  (physical escape hatch); otherwise start BLE advertising if
//                  it isn't already running
void handleButtonWhileAwake() {
    const bool held = buttonHeld();

    if (s_awaitButtonRelease) {
        s_awaitButtonRelease = held;
        return;
    }

    if (!s_buttonArmed) {
        if (!held) {
            return;
        }
        buttonPress::begin(/*held=*/true);
        s_buttonArmed = true;
    }

    const buttonPress::PressPhase phase = buttonPress::poll(held);
    if (phase == buttonPress::PressPhase::Idle) {
        return;  // still measuring
    }

    if (phase == buttonPress::PressPhase::Long) {
        openBleWindowOrForceLow("Long press");
    } else {
        LOG_INFO(TAG_SYS, "Short press: capturing photo");
        (void)capture::request(/*waitForDone=*/false);
        // Same activity promotion handleBleCommand() applies: a deliberate
        // capture is user activity, so it lifts the session out of the 2-min
        // advertising window and onto the full idle timeout.
        promoteToPhotoWake("Short press during advertising window");
    }

    buttonPress::reset();
    s_buttonArmed = false;
    s_awaitButtonRelease = true;
    lastActivityMs = millis();
}
#endif

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Shared radio teardown + deep sleep: stop HTTP, mDNS, Wi-Fi, stop BLE
// advertising, deinit NimBLE, re-arm EXT1 wake, enter deep sleep. Called only
// from loop() (single-threaded); never returns.
static void shutdownRadiosAndDeepSleep() {
    // Past this point the blocking waits below are expected to exceed the
    // loopTask budget, and there is nothing to recover into — we are going to
    // deep sleep either way.
    releaseWatchdogForShutdown();
    // Take the card back from any USB host BEFORE waiting on the camera: the
    // capture path cannot complete while MSC still owns the card, and sleeping
    // with the host holding a mounted volume risks the FAT. No-op unless
    // USB_MSC=1.
#if defined(BOARD_WAVESHARE_POC)
    const batteryStandby::Shutdown shutdown{
        []() -> bool {
            usbMsc::prepareForSleep();
            return capture::closeAndDrain();
        },
        []() {
            httpServer::stop();
            mdnsManager::stop();
            wifiManager::disconnect();
            bleConnectivity::teardown();
        },
        []() { logger::shutdown(); }, []() -> bool { return storage::unmount(); },
        []() -> bool { return camera::shutdown() && pocHardware::setCameraPower(false); }};
    if (!batteryStandby::closeServices(shutdown)) {
        LOG_ERROR(TAG_SYS, "battery: shutdown failed; camera left protected, retrying later");
        configureWatchdogForConnectivity();
        noteActivity();
        return;
    }
    batteryMonitor::loadChanged();          // camera/radios/storage now off: new load baseline
    batteryMonitor::tick(millis(), false);  // commit invalidation to RTC before reset
    rgbLed::prepareForSleep(false);  // LED dark in sleep, whatever the charge estimate
#else
    usbMsc::prepareForSleep();
    capture::waitForIdle();  // never sleep mid SD write (Core-1 capture)
    // A clock set moments ago may still be waiting for loop(); persist it now,
    // while I2C and NVS are still up, so it survives the sleep (and, on the
    // POC, a power-off).
    wallClock::flush();
    httpServer::stop();
    mdnsManager::stop();
    wifiManager::disconnect();
    // Route the radio down through teardown() rather than a bare
    // NimBLEDevice::deinit(true): it drains in-flight notifiers, gives the
    // queued Status PDU (GOING_TO_SLEEP) its flush window, and quiesces the
    // log_ble_stream task before the characteristics are freed. It is also
    // idempotent, so a device already switched to Wi-Fi (BLE torn down) no
    // longer double-deinits.
    bleConnectivity::teardown();
    rgbLed::prepareForSleep();
#endif
    LOG_INFO(TAG_BLE, "Radios shutdown complete");
    enterDeepSleep();  // arms EXT1, logs "Entering deep sleep", Serial.flush(),
                       // esp_deep_sleep_start()
}

#if defined(BOARD_WAVESHARE_POC)
void monitorAfterStartupFailure() { shutdownRadiosAndDeepSleep(); }
#endif

// Pre-sleep shutdown with notice (inactivity timeout + SLEEP command only,
// per gatt-profile.yaml's GOING_TO_SLEEP rule). Emits `GOING_TO_SLEEP` on the Status
// characteristic, then tears down and sleeps. The bounded flush window that
// lets the notify reach the air (`cfg::BLE_NOTIFY_FLUSH_MS`) lives inside
// bleConnectivity::teardown(), which the shutdown path below calls — one
// implementation for both the sleep and the transport-switch teardown.
static void enterDeepSleepWithNotice() {
    rgbLed::fadeToSleep();  // blocking magenta fade, ~255 ms (esp32_spec.md §4.5.8)
    LOG_INFO(TAG_SYS, "Emitting GOING_TO_SLEEP before deep sleep");
    eventBus::publishGoingToSleep();
    shutdownRadiosAndDeepSleep();
}
#endif

// ---------------------------------------------------------------------------
// Session state accessors (PowerSession.h). The variables above never leave
// this file, so nothing outside can sleep the device or rewrite the clock
// behind loop()'s back.
// ---------------------------------------------------------------------------

void noteActivity() { lastActivityMs = millis(); }

void requestShutdown(ShutdownRequest request) { s_shutdownRequest.store(request); }

void setConnectivityMode(ConnectivityMode mode) { s_connectivityMode = mode; }

// The advertising window bounds WAITING FOR SOMEONE TO CONNECT, and ends when
// they do (feature.md §2). Any proof of a live session — a BLE write, PING
// included, or a deliberate button capture — graduates the session to the full
// connectivity idle timeout. Without this, a heartbeat-only session kept
// LongPressWindow's stale s_modeStartMs and slept INSTANTLY, notice-free, the
// moment the central dropped.
void promoteToPhotoWake(const char* reason) {
    if (s_connectivityMode != ConnectivityMode::LongPressWindow) {
        return;
    }
    s_connectivityMode = ConnectivityMode::PhotoWake;
    LOG_INFO(TAG_SYS, "%s: promoting to full connectivity mode (idle timeout %lu ms)", reason,
             static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
}

// Anchor the advertising window on the threshold-crossing instant, which is
// *now* — classifyWakePress() returns the moment the 3 s threshold is crossed,
// while the button is still held. Subtracting the threshold means a 5 s hold
// still yields a full 120 s window.
void anchorAdvertisingWindow() { s_modeStartMs = millis() - cfg::BUTTON_LONG_PRESS_MS; }

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Deferred shutdown, consumed on the loop task so the sequence is
// single-threaded — `esp_deep_sleep_start()` never returns, so the "exactly
// once" guarantee is structural rather than mutex-based. MUST run before
// processIdleSleep(): handleHttpSleepRequest's contract relies on an explicit
// request bypassing the Wi-Fi idle-sleep suppression.
void processShutdownRequest() {
    switch (s_shutdownRequest.load()) {
        case ShutdownRequest::TransferComplete:
            // No GOING_TO_SLEEP on this path (contract: the notice is only
            // for inactivity-timeout + SLEEP, per the contract's
            // GOING_TO_SLEEP rule).
            LOG_INFO(TAG_BLE, "Shutting down radios (TRANSFER_COMPLETE)");
            shutdownRadiosAndDeepSleep();
            return;  // never reached

        case ShutdownRequest::SleepWithNotice:
            LOG_INFO(TAG_BLE, "Sleep requested (SLEEP command)");
            enterDeepSleepWithNotice();
            return;  // never reached

        case ShutdownRequest::None:
            break;
    }
}

// Idle-timeout and advertising-window deep sleep. Either branch may never
// return.
void processIdleSleep() {
    // A LIVE Wi-Fi surface is already covered by `linkEstablished` below,
    // which asks transport::isWifiTransport(). What that misses is the window
    // AFTER the radio drops: WIFI_TEARDOWN_GRACE_MS of deliberate slack for
    // final ACKs/FINs — never sleep in the same tick the surface came down.
    // This cannot strand the device awake: the surface is itself bounded by
    // WIFI_SURFACE_IDLE_TIMEOUT_MS, and shutdownWifiSurface's lastActivityMs
    // reset grants exactly one IDLE_TIMEOUT_MS reconnect window over the BLE
    // advertising it restores before the idle branch below sleeps the device.
    const bool wifiTeardownBusy = transport::wifiSurfaceTeardownPending();

    // Same suppression for a USB host holding the card. Cutting power while the
    // host has the volume mounted (and dirty FAT cache) is the most likely
    // corruption path we can actually control. Always false unless USB_MSC=1.
    const bool mscBusy = usbMsc::isMscActive();

    // An ESTABLISHED link is never idled out. Once the app is connected — over
    // BLE with a central attached, or over any Wi-Fi transport — going to sleep
    // is the app's decision to make, not a timer's: SLEEP over BLE,
    // POST /sleep over HTTP, or TRANSFER_COMPLETE. A phone that is connected but
    // quiet (screen off, user watching the nursery rather than tapping) was
    // being disconnected out from under itself at IDLE_TIMEOUT_MS.
    //
    // The cost is real and deliberate: with a central attached and no explicit
    // sleep request, nothing here will ever power the device down. The
    // advertising-window branch below still bounds the case that matters for
    // battery — a long press that NOBODY connects to.
    const bool linkEstablished =
        bleConnectivity::isCentralConnected() || transport::isWifiTransport();

    if (!cfg::SLEEP_DISABLED && !wifiTeardownBusy && !mscBusy && !linkEstablished &&
        millis() - lastActivityMs > cfg::IDLE_TIMEOUT_MS) {
        LOG_INFO(TAG_SYS, "Idle timeout reached, entering deep sleep with notice");
        enterDeepSleepWithNotice();
    }

    // Mode-aware idle timeout. The 2-min advertising window is anchored at
    // the long-press threshold-crossing instant (s_modeStartMs, NOT
    // lastActivityMs), so a held press does not "consume" the window budget.
    // Promotion from LongPressWindow -> PhotoWake (in noteBleActivity, on ANY
    // write including PING) makes subsequent idle checks fall into the branch
    // above — so a session that connected and proved itself once can never
    // reach this branch again, even after its central drops (it gets the full
    // IDLE_TIMEOUT_MS reconnect grace instead of an instant, notice-free sleep
    // on a stale window deadline).
    // Same teardown-window suppression as the idle branch above: an
    // advertising window that elapses while a phone is mid-transfer over
    // Wi-Fi must not sleep.
    //
    // `linkEstablished` for the same reason as above: the window is time for
    // SOMEONE TO CONNECT. While they are connected it must never fire.
    if (!cfg::SLEEP_DISABLED && !wifiTeardownBusy && !mscBusy && !linkEstablished &&
        s_connectivityMode == ConnectivityMode::LongPressWindow) {
        if (millis() - s_modeStartMs > cfg::BLE_ADVERTISING_WINDOW_MS) {
            LOG_INFO(TAG_SYS,
                     "BLE advertising window elapsed (%lu ms), "
                     "entering deep sleep",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            // No GOING_TO_SLEEP here either — contract lists only
            // inactivity-timeout + SLEEP as notice triggers.
            rgbLed::setRGB(0, 0, 0);  // instant dark, no fade (esp32_spec.md §4.5.10)
            shutdownRadiosAndDeepSleep();
        }
    }
}
#endif

}  // namespace power
