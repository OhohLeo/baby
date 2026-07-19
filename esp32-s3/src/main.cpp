#include <Arduino.h>
#include <BLEDevice.h>

#include <array>

#include "BleCommandParser.h"
#include "BleConnectivity.h"
#include "ButtonPress.h"
#include "CameraHandler.h"
#include "Config.h"
#include "DeepSleep.h"
#include "HttpServer.h"
#include "Logger.h"
#include "MdnsManager.h"
#include "Storage.h"
#include "WifiManager.h"
#include "driver/rtc_io.h"
#include "esp_sleep.h"
#include "esp_task_wdt.h"

RTC_DATA_ATTR int32_t operationalBootCount = 0;

static constexpr gpio_num_t BUTTON_GPIO = static_cast<gpio_num_t>(cfg::ButtonPins::BUTTON);

// Connectivity mode keeps the device awake to serve BLE provisioning + HTTP.
// `shutdownRequested` is set from the BLE write callback (TRANSFER_COMPLETE) and
// consumed in loop(), so the BLE stack is never torn down from inside its own
// callback. `lastActivityMs` drives the idle-timeout deep sleep.
//
// `s_connectivityMode` selects the idle timeout used by `loop()`:
//   - ColdBoot       : not a button wake; existing connectivity behavior.
//   - PhotoWake      : short-press wake; photo captured, 5 min idle.
//   - LongPressWindow: long-press wake; 2 min BLE advertising window, anchored
//                      at the threshold-crossing instant via `s_modeStartMs`.
// On any non-PING app-level BLE command during LongPressWindow, the device
// promotes to PhotoWake for the rest of the session (see handleBleCommand).
enum class ConnectivityMode : uint8_t {
    ColdBoot,
    PhotoWake,
    LongPressWindow,
};

static volatile bool shutdownRequested = false;
static volatile uint32_t lastActivityMs = 0;
static ConnectivityMode s_connectivityMode = ConnectivityMode::ColdBoot;
static uint32_t s_modeStartMs = 0;

void handleBleCommand(const String& command) {
    // Activity promotion: any command that reaches us means the app did
    // something app-level. PING is short-circuited inside onWrite at
    // BleConnectivity.cpp and never reaches this callback, so it cannot
    // promote — it is a link-level heartbeat. If we are inside the long-press
    // advertising window, switch to full connectivity idle timeout for the
    // rest of the session so provisioning / commands are not capped at 2 min.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        s_connectivityMode = ConnectivityMode::PhotoWake;
        LOG_INFO(TAG_SYS,
                 "App activity during advertising window: "
                 "promoting to full connectivity mode (idle timeout %lu ms)",
                 static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
    }
    lastActivityMs = millis();
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse(command);

    switch (cmd.type) {
        case bleCommandParser::CommandType::PROV:
            LOG_INFO(TAG_BLE, "PROV command: %s", cmd.ssid.c_str());
            if (wifiManager::connectSTA(cmd.ssid, cmd.password)) {
                wifiManager::saveCredentials(cmd.ssid, cmd.password);
                mdnsManager::start();
                httpServer::start();
                bleConnectivity::notifyConnected("STA");
                bleConnectivity::notifyIpReady(wifiManager::getIPAddress());
            } else {
                bleConnectivity::notifyErrorWifi();
            }
            break;

        case bleCommandParser::CommandType::START_SOFTAP:
            LOG_INFO(TAG_BLE, "START_SOFTAP command");
            if (wifiManager::startSoftAP()) {
                mdnsManager::start();
                httpServer::start();
                bleConnectivity::notifyConnected("AP");
                bleConnectivity::notifyIpReady(wifiManager::getIPAddress());
            } else {
                bleConnectivity::notifyErrorWifi();
            }
            break;

        case bleCommandParser::CommandType::HOTSPOT:
            LOG_INFO(TAG_BLE, "HOTSPOT command: %s", cmd.ssid.c_str());
            if (wifiManager::connectHotspot(cmd.ssid, cmd.password)) {
                wifiManager::saveCredentials(cmd.ssid, cmd.password);
                mdnsManager::start();
                httpServer::start();
                bleConnectivity::notifyConnected("HOTSPOT");
                bleConnectivity::notifyIpReady(wifiManager::getIPAddress());
            } else {
                bleConnectivity::notifyErrorWifi();
            }
            break;

        case bleCommandParser::CommandType::TRANSFER_COMPLETE:
            LOG_INFO(TAG_BLE, "TRANSFER_COMPLETE command, requesting radio shutdown");
            // Defer teardown to loop(): calling BLEDevice::deinit() here would free
            // the BLE stack from inside its own GATT write callback (use-after-free).
            shutdownRequested = true;
            break;

        default:
            LOG_WARNING(TAG_BLE, "Unknown command type");
            break;
    }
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

// Block until the shutter button is released (sustained HIGH). Without this we
// re-arm EXT1 (ANY_LOW) and call esp_deep_sleep_start() while the button is
// still pressed, so it wakes again immediately — capturing photos in a loop for
// as long as the button is held.
// cppcheck-suppress unusedFunction
void waitForButtonRelease() {
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);
    constexpr int RELEASE_STABLE_MS = 50;  // debounce: require a steady release
    int stableMs = 0;
    while (stableMs < RELEASE_STABLE_MS) {
        stableMs = (digitalRead(static_cast<int>(BUTTON_GPIO)) == HIGH) ? stableMs + 10 : 0;
        delay(10);
    }
    LOG_INFO(TAG_SYS, "Button released");
}

// cppcheck-suppress unusedFunction
void configureExt1Wakeup() {
    rtc_gpio_pullup_en(BUTTON_GPIO);
    rtc_gpio_pulldown_dis(BUTTON_GPIO);
    // Keep the RTC peripherals powered through deep sleep so the internal
    // pull-up above stays active; otherwise the button GPIO can float low and
    // re-trigger ANY_LOW the instant we sleep. Costs a little sleep current.
    esp_sleep_pd_config(ESP_PD_DOMAIN_RTC_PERIPH, ESP_PD_OPTION_ON);
    esp_sleep_enable_ext1_wakeup(deepsleep::BUTTON_PIN_BITMASK, ESP_EXT1_WAKEUP_ANY_LOW);
    LOG_INFO(TAG_SYS, "EXT1 wakeup configured on GPIO %u", cfg::ButtonPins::BUTTON);
}

// cppcheck-suppress unusedFunction
void deinitWatchdogIfActive() {
    esp_err_t err = esp_task_wdt_deinit();
    if (err == ESP_OK) {
        LOG_INFO(TAG_SYS, "Watchdog de-initialized");
    }
}

void capturePhoto() {
    if (!storage::initStorage()) {
        LOG_ERROR(TAG_STRG, "SD init failed");
    } else {
#if LOG_ENABLE_FILE
        logger::start();
#endif
        std::array<char, cfg::FILENAME_BUF_SIZE> filename{};
        deepsleep::generateFilename(filename.data(), filename.size(), operationalBootCount);

        camera::CaptureResult result = camera::capture();
        if (!result.valid) {
            LOG_ERROR(TAG_CAM, "Capture failed");
            return;
        }

        bool success = storage::saveFile(filename.data(), result.data, result.length);
        if (success) {
            LOG_INFO(TAG_CAM, "[SAVED] %s (%zu bytes)", filename.data(), result.length);
        } else {
            LOG_ERROR(TAG_CAM, "Photo save failed");
        }

        camera::release();
    }
}

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION
void simulateDeepSleep() {
    LOG_INFO(TAG_SYS, "Entering deep sleep");
#if LOG_ENABLE_FILE
    logger::shutdown();
#endif
    Serial.flush();
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);
    while (digitalRead(static_cast<int>(BUTTON_GPIO)) == HIGH) {
        delay(10);
    }
}
#else
void enterDeepSleep() {
    LOG_INFO(TAG_SYS, "Entering deep sleep");
#if LOG_ENABLE_FILE
    logger::shutdown();
#endif
    Serial.flush();
    esp_deep_sleep_start();
}
#endif

// cppcheck-suppress unusedFunction
void setup() {
    initLogger();

    bleConnectivity::init();
    bleConnectivity::setCommandCallback(handleBleCommand);

    if (wifiManager::hasStoredCredentials()) {
        LOG_INFO(TAG_SYS, "Stored credentials found, attempting auto-reconnect");
        if (wifiManager::autoReconnect()) {
            mdnsManager::start();
            httpServer::start();
            bleConnectivity::notifyConnected("STA");
            bleConnectivity::notifyIpReady(wifiManager::getIPAddress());
            LOG_INFO(TAG_SYS, "Auto-reconnect successful");
        } else {
            LOG_WARNING(TAG_SYS, "Auto-reconnect failed, falling back to BLE advertising");
            bleConnectivity::notifyErrorWifi();
        }
    } else {
        LOG_INFO(TAG_SYS, "No stored credentials, starting BLE advertising");
    }

    // Always advertise so the app can connect over BLE — whether we auto-reconnected
    // (IDLE state = advertising + HTTP ready) or are waiting for provisioning.
    bleConnectivity::startAdvertising();

    if (!camera::init()) {
        LOG_ERROR(TAG_CAM, "Camera initialization failed");
    }
    LOG_INFO(TAG_SYS, "Camera profile: %s", camera::profileName());

    operationalBootCount++;

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION
    // NOTE: long-press advertising window is gated off in Wokwi simulation for
    // Phase 1. The diverged loop below still serves single-press capture tests
    // (the simulation covers deep-sleep wake + capturePhoto only).
    LOG_INFO(TAG_SYS, "[BOOT] cold boot, count=%ld", static_cast<long>(operationalBootCount));

    while (true) {
        simulateDeepSleep();
        operationalBootCount++;
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        capturePhoto();
    }
#else
    esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();

    if (cause == ESP_SLEEP_WAKEUP_EXT1) {
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        // Classify the press. The button was LOW at the wake instant and is
        // polled here (no ISR). We begin the timing reference at "now" and
        // poll until the press is classified as Short (release before
        // threshold) or Long (threshold crossed, still held). The 20 ms
        // poll cadence matches the existing waitForButtonRelease() debounce.
        buttonPress::begin(/*held=*/digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW);
        buttonPress::PressPhase phase = buttonPress::PressPhase::Idle;
        while (phase == buttonPress::PressPhase::Idle) {
            phase = buttonPress::poll(digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW);
            delay(cfg::BUTTON_DEBOUNCE_MS);
        }
        if (phase == buttonPress::PressPhase::Long) {
            s_connectivityMode = ConnectivityMode::LongPressWindow;
            // Window is measured from the 2 s threshold-crossing instant,
            // not from release. Subtract the threshold so a 4 s hold leaves
            // exactly 2 minutes of window, not 1:58.
            s_modeStartMs = millis() - cfg::BUTTON_LONG_PRESS_MS;
            LOG_INFO(TAG_SYS,
                     "Long-press wake: BLE advertising window active "
                     "(%lu ms budget)",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            // Skip photo capture on long-press.
        } else {
            s_connectivityMode = ConnectivityMode::PhotoWake;
            capturePhoto();
        }
        buttonPress::reset();
    } else {
        LOG_INFO(TAG_SYS, "[BOOT] cold boot, count=%ld", static_cast<long>(operationalBootCount));
        s_connectivityMode = ConnectivityMode::ColdBoot;
    }

    // Mandatory on both paths: without this we re-arm EXT1 (ANY_LOW) and call
    // esp_deep_sleep_start() while the button is still pressed, waking again
    // immediately and looping forever.
    waitForButtonRelease();

    // Stay awake to serve BLE provisioning + HTTP; loop() pumps the HTTP server and
    // deep-sleeps on TRANSFER_COMPLETE or after IDLE_TIMEOUT_MS of inactivity. The
    // task watchdog is released so the long-lived loop doesn't trip it.
    deinitWatchdogIfActive();
    lastActivityMs = millis();
    LOG_INFO(TAG_SYS, "Connectivity mode active (idle timeout %lu ms)",
             static_cast<unsigned long>(cfg::IDLE_TIMEOUT_MS));
#endif
}

// cppcheck-suppress unusedFunction
void loop() {
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    httpServer::handleClient();

    if (shutdownRequested) {
        LOG_INFO(TAG_BLE, "Shutting down radios (TRANSFER_COMPLETE)");
        httpServer::stop();
        mdnsManager::stop();
        wifiManager::disconnect();
        bleConnectivity::stopAdvertising();
        BLEDevice::deinit(true);
        LOG_INFO(TAG_BLE, "Radios shutdown complete");
        configureExt1Wakeup();
        enterDeepSleep();
        return;
    }

    if (millis() - lastActivityMs > cfg::IDLE_TIMEOUT_MS) {
        LOG_INFO(TAG_SYS, "Idle timeout reached, entering deep sleep");
        configureExt1Wakeup();
        enterDeepSleep();
    }

    // Mode-aware idle timeout. The 2-min advertising window is anchored at
    // the long-press threshold-crossing instant (s_modeStartMs, NOT
    // lastActivityMs), so a held press does not "consume" the window budget.
    // Promotion from LongPressWindow -> PhotoWake (in handleBleCommand) makes
    // subsequent idle checks fall into the 5-min branch above.
    if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
        if (millis() - s_modeStartMs > cfg::BLE_ADVERTISING_WINDOW_MS) {
            LOG_INFO(TAG_SYS,
                     "BLE advertising window elapsed (%lu ms), "
                     "entering deep sleep",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            configureExt1Wakeup();
            enterDeepSleep();
        }
    }
#endif
}
