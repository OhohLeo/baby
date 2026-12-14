#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

#include "BatteryMonitor.h"
#include "BleConnectivity.h"
#include "BootConfig.h"
#include "ButtonPress.h"
#include "CameraHandler.h"
#include "CaptureService.h"
#include "CommandSurface.h"
#include "Config.h"
#include "CooperativeWait.h"
#include "HttpServer.h"
#include "Logger.h"
#include "PocHardware.h"
#include "PowerSession.h"
#include "PreviewStore.h"
#include "RgbLed.h"
#include "Storage.h"
#include "Transport.h"
#include "USBMscManager.h"
#include "WallClock.h"
#include "esp_sleep.h"
#include "esp_task_wdt.h"

RTC_DATA_ATTR int32_t operationalBootCount = 0;
static TaskHandle_t s_batteryPumpOwner = nullptr;
static void pumpBatteryDuringWait() {
    if (xTaskGetCurrentTaskHandle() != s_batteryPumpOwner) return;
    batteryMonitor::tick(millis(), false);  // never notify/publish from inside teardown
    rgbLed::setBatteryCue(battery::ledCue(batteryMonitor::snapshot()));
    rgbLed::tick();
}

void initLogger() {
    Serial.begin(115200);
    unsigned long start = millis();
    while (!Serial && (millis() - start) < 2000) {
        delay(10);
    }

#if LOG_ENABLE_FILE
    logger::init();
#endif

    LOG_INFO(TAG_SYS, "Logger initialized");
}

// cppcheck-suppress unusedFunction
void setup() {
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    // Deliberately ahead of initLogger(): the button is released long before
    // Serial/BLE/Wi-Fi/camera init finishes, so classification has to happen
    // first and the outcome is logged further down. Costs nothing on a cold
    // boot and at most BUTTON_LONG_PRESS_MS on a held press.
    const esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
    bool ext1Wake = (cause == ESP_SLEEP_WAKEUP_EXT1);
    buttonPress::PressPhase wakePhase = buttonPress::PressPhase::Idle;
#if defined(BOARD_WAVESHARE_POC)
    if (cause == ESP_SLEEP_WAKEUP_TIMER) {
        wakePhase = power::handleBatteryTimerWake();
        ext1Wake = true;  // only an actual classified button returns from standby
    } else {
        (void)pocHardware::init();
        (void)pocHardware::ensureBatteryPower();
        // 30 s sleep probes keep the history continuous across a button
        // wake; only a cold boot starts a fresh estimate.
        power::beginBatteryMonitoring(cause == ESP_SLEEP_WAKEUP_UNDEFINED);
    }
#endif
    if (ext1Wake && wakePhase == buttonPress::PressPhase::Idle) {
        wakePhase = power::classifyWakePress();
    }
    if (wakePhase == buttonPress::PressPhase::Long) {
        power::anchorAdvertisingWindow();
    }
#endif

#if !defined(BOARD_WAVESHARE_POC)
    power::beginBatteryMonitoring(true);
#endif
    batteryMonitor::loadChanged();  // actual operational startup, never timer-only probes
    s_batteryPumpOwner = xTaskGetCurrentTaskHandle();
    cooperativeWait::setPump(pumpBatteryDuringWait);
    // Start dark, including after a deep-sleep wake. The self-test verdict
    // and radio lifecycle below select the first visible status colour.
    rgbLed::init();

    initLogger();
#if defined(BOARD_WAVESHARE_POC)
    if (!pocHardware::init()) {
        LOG_WARNING(TAG_SYS, "POC I2C bus init failed; RTC unavailable");
    }
    uint8_t exioBefore = 0;
    uint8_t exioAfter = 0;
    if (pocHardware::releaseSdD3(exioBefore, exioAfter)) {
        LOG_INFO(TAG_SYS, "POC expander EXIO 0x%02x -> 0x%02x, SD D3 (EXIO2) high",
                 static_cast<unsigned>(exioBefore), static_cast<unsigned>(exioAfter));
    } else {
        LOG_WARNING(TAG_SYS, "POC expander: SD D3 (EXIO2) not high (0x%02x -> 0x%02x)",
                    static_cast<unsigned>(exioBefore), static_cast<unsigned>(exioAfter));
    }
#endif
    // Seed the wall clock HERE: after the POC I2C bus is up (the PCF85063A
    // shares it with SCCB), before camera::init() takes that bus, and before
    // the wake-path capture below, which must already see the seeded time.
    // Single-threaded, so the RTC read cannot contend with anything.
    wallClock::initAtBoot();
    // SD mutex must exist before the Core-1 capture task can contend for it.
    storage::initSdLock();
    // Same reason: the preview cache is written on Core 1 and read on loopTask,
    // so its metadata mutex must exist before either can touch it.
    previewStore::init();
    // Serialise logger SD flush against Core-1 capture / HTTP (Logger stays
    // Storage-agnostic via function-pointer hooks).
    logger::setSdLockHooks(storage::lockSd, storage::unlockSd);
    LOG_INFO(TAG_SYS, "Arduino loopTask on core %d (WiFi/BLE affinity)",
             static_cast<int>(xPortGetCoreID()));

    // Camera comes up HERE, as early as the logger allows, and deliberately not
    // next to the self-test verdict that consumes `camOk` further down.
    //
    // The sensor's exposure/white-balance loops need frames to converge
    // (cfg::CAMERA_WARMUP_BUDGET_MS). Initialising here means they converge
    // while the rest of setup() runs — bootConfig's SD read, USB MSC, the
    // Core-1 task, the BLE stack, advertising — so a shutter press that arrives
    // afterwards pays nothing for it. Initialising next to the verdict, as this
    // used to, left the budget entirely on the capture path.
    //
    // The VERDICT stays where it was: it must land after
    // onBleAdvertisingStart() so the RGB state machine is not driven backwards,
    // and the halt-on-failure below is owned by main.cpp (feature.md §4.6).
#if defined(RGB_LED_FORCE_SELFTEST_FAIL)
    const bool camOk = false;  // test seam: force self-test failure (§4.5.2 / §6)
#else
    const bool camOk = camera::init();
#endif

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    // Diagnostic boot override (lib/BootConfig): /config.json on the SD card,
    // read exactly here — single-threaded, the SD lock exists, and neither
    // the Core-1 capture task nor USB MSC can contend for the card yet.
    // Absent or invalid file → active() stays false and the stock boot below
    // runs untouched. Compiled out for Wokwi: no SD in the sim, and
    // ensureMounted()'s bounded retries must not delay timing-sensitive sim
    // witnesses.
    (void)storage::mountAtBoot();  // patient first mount; load() then finds it mounted
    (void)bootConfig::load();
    if (bootConfig::active()) {
        LOG_WARNING(TAG_SYS,
                    "=== DIAGNOSTIC BOOT CONFIG ACTIVE (mode=%s) — "
                    "production invariants overridden ===",
                    bootConfig::modeLabel(bootConfig::get().mode));
    }
#endif
    // A diagnostic Wi-Fi boot never starts BLE at all — that is the clean
    // radio baseline the config exists to provide.
    const bool diagWifiBoot =
        bootConfig::active() && (bootConfig::get().mode == bootConfig::Mode::WifiSta ||
                                 bootConfig::get().mode == bootConfig::Mode::Hotspot);

    // Before the Core-1 task exists, so the gate is wired the first time
    // usbMsc::update() can possibly take the card. No-op unless USB_MSC=1.
    usbMsc::setCameraGateCallbacks(capture::pauseForMsc, capture::resumeAfterMsc);
    (void)usbMsc::begin();

    capture::startTask();

    if (!diagWifiBoot) {
        commands::startBleStack();
    }
    commands::wireHttpHandlers();

    if (!diagWifiBoot) {
        // Advertise so the app can connect over BLE — the one boot-time
        // surface on every stock wake (cold boot, long press, short press).
        // The device must always come up connectable: whatever woke it,
        // Bluetooth is how the app reaches it. The sole exception is the
        // diagnostic Wi-Fi boot below.
        bleConnectivity::startAdvertising();
        rgbLed::onBleAdvertisingStart();  // LED → advertising blink (esp32_spec.md §4.5.3)
    } else {
        // Diagnostic Wi-Fi boot: queue the bring-up and let the first loop()
        // tick run it through the stock pending-op machinery, so
        // finalizeWifiBringUp keeps ownership of s_activeTransport, the
        // exclusivity teardown (a no-op on the never-started BLE stack),
        // PS_NONE, mdns/http start, and the sleep guards. If it fails,
        // failActiveWifiOp falls back to the stock BLE boot.
        const bootConfig::Config& diag = bootConfig::get();
        if (diag.mode == bootConfig::Mode::Hotspot) {
            (void)transport::queueHotspot(String(diag.ssid), String(diag.password));
        } else {
            (void)transport::queueConnect(String(diag.ssid), String(diag.password));
        }
    }

    // THERE IS NO BOOT WI-FI POLICY, DELIBERATELY. Do not restore one.
    //
    // SOLE EXCEPTION: /config.json on the SD card (lib/BootConfig) — a
    // diagnostic-only, loudly-logged, opt-in override for benching one
    // transport in isolation. Absent file, everything below holds verbatim.
    //
    // The device always starts on Bluetooth, whatever woke it. Every Wi-Fi entry
    // point is a request that arrives over that link — CONNECT:,
    // HOTSPOT: — and none of them can be anticipated at boot:
    //  - it cannot rejoin, because credentials are never stored (see
    //    WifiManager: nothing about a connection survives a power cycle, so that
    //    every session exercises a real establishment);
    //  - it cannot scan, because scanning is on-request only (SCAN_WIFI);
    //  - and a successful bring-up here would tear BLE down seconds later under
    //    the exclusivity invariant (finalizeWifiBringUp) — leaving a device that
    //    has just powered on unreachable by the app that is looking for it.
    //
    // The `provisioning_strategy` preference is gone with the stored
    // credentials — with no remembered network there is nothing for a strategy
    // to choose between. This supersedes smart-wifi-provisioning's boot
    // rejoin/scan rules.

    if (camOk) {
        LOG_INFO(TAG_RGB, "rgb: self-test verdict (ok=%d)", 1);
        LOG_INFO(TAG_SYS, "Camera profile: %s", camera::profileName());
        // Advertising LED state was already set by the onBleAdvertisingStart()
        // hook above (esp32_spec.md §4.5.3); nothing more to do on success.
    } else {
        LOG_INFO(TAG_RGB, "rgb: self-test verdict (ok=%d)", 0);
        rgbLed::set(rgbLed::State::SelfTestFail);  // blocking red x3
        LOG_ERROR(TAG_CAM, "Camera initialization failed");
        // feature.md §4.6: halt is owned by main.cpp, not RgbLed.
#if defined(BOARD_WAVESHARE_POC)
        power::monitorAfterStartupFailure();
#endif
        while (true) {
            delay(100);
        }
    }

    // Pump the non-blocking advertising blink once so the §6
    // "rgb: BLE advertising blink" log line is emitted before the Wokwi
    // diverged loop's first simulateDeepSleep() (which has no loop()). On the
    // non-Wokwi path loop() continues pumping tick() each iteration.
    rgbLed::tick();

    operationalBootCount++;

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION
    // NOTE: long-press advertising window is gated off in Wokwi simulation for
    // Phase 1. The diverged loop below still serves single-press capture tests
    // (the simulation covers deep-sleep wake + capturePhoto only).
    LOG_INFO(TAG_SYS, "[BOOT] cold boot, count=%ld", static_cast<long>(operationalBootCount));

    while (true) {
        power::simulateDeepSleep();  // rgbLed::fadeToSleep() runs at its top (§4.5.11)
        operationalBootCount++;
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        capture::captureBlocking();  // → one Core-1 attempt; sim has no subscribed central
        // The sim has no real central, so isStatusSubscribed() is false and the sim
        // behaves exactly as today apart from the id source.
        rgbLed::onBleAdvertisingStart();
        rgbLed::tick();
    }
#else
    // `cause` / `wakePhase` were resolved at the top of setup(); acting on the
    // classification is deferred to here so the capture runs after
    // camera::init() and the logs land after initLogger().
    if (ext1Wake) {
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        if (wakePhase == buttonPress::PressPhase::Long) {
            power::setConnectivityMode(power::ConnectivityMode::LongPressWindow);
            LOG_INFO(TAG_SYS,
                     "Long-press wake: BLE advertising window active "
                     "(%lu ms budget)",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            // Skip photo capture on long-press.
        } else {
            // One press = one photo, then the device stays up in connectivity
            // mode like any other wake: BLE already advertising (above), idle
            // timeout in loop() decides when it goes back down. The earlier
            // photo-only variant slept right here — without re-arming EXT1,
            // which left the button dead until a power cycle — and it also
            // meant a press never gave the app a device to connect to.
            power::setConnectivityMode(power::ConnectivityMode::PhotoWake);
            (void)capture::request(/*waitForDone=*/true);
        }
    } else {
        LOG_INFO(TAG_SYS, "[BOOT] cold boot, count=%ld", static_cast<long>(operationalBootCount));
        power::setConnectivityMode(power::ConnectivityMode::ColdBoot);
    }

    // Mandatory on both paths: without this we re-arm EXT1 (ANY_LOW) and call
    // esp_deep_sleep_start() while the button is still pressed, waking again
    // immediately and looping forever.
    power::waitForButtonRelease();

    // Stay awake to serve BLE provisioning + HTTP; loop() pumps the HTTP server
    // and deep-sleeps on TRANSFER_COMPLETE or after IDLE_TIMEOUT_MS of
    // inactivity. The watchdog is re-aimed at loopTask (see the function) so a
    // wedged loop still reboots the device instead of stranding it awake.
    power::configureWatchdogForConnectivity();
    power::noteActivity();
    LOG_INFO(TAG_SYS, "Connectivity mode active (idle timeout %lu ms)",
             static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
    if (cfg::SLEEP_DISABLED) {
        // Serial is the only place an operator will notice which firmware is
        // on the board — announce a debug build every boot.
        LOG_WARNING(TAG_SYS,
                    "NO_SLEEP build: idle timeout, BLE advertising window and "
                    "Wi-Fi surface idle timeout DISABLED (SLEEP command still sleeps)");
    }
#endif
}

// cppcheck-suppress unusedFunction
void loop() {
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    batteryMonitor::tick(millis(), true);
    rgbLed::setBatteryCue(battery::ledCue(batteryMonitor::snapshot()));
    rgbLed::tick();  // pump non-blocking animations (advertising blink /
                     // command-flash auto-revert) — esp32_spec.md §4.3 / §4.4
    power::handleButtonWhileAwake();
    power::handleSerialBenchWake();  // `BLE_WINDOW` over USB serial == long press
    // Settle SD-card ownership before any handler below can touch the card.
    // No-op unless USB_MSC=1.
    usbMsc::update();
    // Pumps the deferred responses, the SSE heartbeat and the SD free-space
    // sample. It no longer serves sockets — the AsyncTCP task does that on
    // Core 1 — so nothing here can be starved by a slow client.
    httpServer::tick();
    // BLE central left → drop Wi-Fi before processing a queued CONNECT that
    // belonged to the departed session.
    transport::processBleCentralDisconnect();
    // Drain deferred CONNECT / HOTSPOT / SCAN_WIFI off the NimBLE
    // host task (see PendingWifiOp). Must run before idle-timeout checks so a
    // just-queued provision is not raced by deep sleep.
    transport::processPendingWifiOp();
    transport::processPendingSwitch();
    // After processPendingSwitch so an in-flight switch owns the radio for the
    // whole tick, and before the shutdown/idle checks below so the deep-sleep
    // guard sees this tick's teardown decision.
    transport::processWifiSurfaceLifetime();
    capture::processPending();
    // The NVS / RTC writes a SET_CLOCK or POST /clock implies, deferred off
    // the NimBLE host and AsyncTCP tasks. Before the shutdown checks so a set
    // in this tick is persisted even if the device sleeps right after.
    wallClock::tick();

    // Deferred shutdown first: an explicit request must bypass the Wi-Fi
    // idle-sleep suppression below (handleHttpSleepRequest relies on this
    // ordering). Never returns if one is pending.
    power::processShutdownRequest();
    // Idle timeout + long-press advertising window. May never return.
    power::processIdleSleep();

    // loopTask shares Core 0 with WiFi/BLE and Arduino only auto-yields on
    // UNICORE builds, so yield explicitly — IDLE0 needs to run even though it
    // is no longer watchdog-subscribed.
    delay(1);
    // Feed the watchdog that configureWatchdogForConnectivity() armed on this
    // task. Placed at the very end so any path that returns early above
    // (shutdown requests, which never come back) does not feed it needlessly.
    (void)esp_task_wdt_reset();
#endif
}
