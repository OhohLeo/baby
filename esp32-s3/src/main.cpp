#include <Arduino.h>
#include <NimBLEDevice.h>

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
#include "RgbLed.h"
#include "Storage.h"
#include "WifiManager.h"
#include "driver/rtc_io.h"
#include "esp_sleep.h"
#include "esp_task_wdt.h"

RTC_DATA_ATTR int32_t operationalBootCount = 0;

static constexpr gpio_num_t BUTTON_GPIO = static_cast<gpio_num_t>(cfg::ButtonPins::BUTTON);

// Connectivity mode keeps the device awake to serve BLE provisioning + HTTP.
// `s_shutdownRequest` is set from the BLE write callbacks (TRANSFER_COMPLETE,
// SLEEP) and consumed in loop(), so the BLE stack is never torn down from
// inside its own callback. `lastActivityMs` drives the idle-timeout deep sleep.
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

// Deferred shutdown request set by BLE command callbacks and consumed in
// loop(). Tearing radios down from inside a GATT write callback would free
// the BLE stack from its own callback (use-after-free), so the callbacks only
// record which shutdown was asked for. Funneling every path through loop()
// keeps the shutdown sequence single-threaded — `esp_deep_sleep_start()`
// never returns, so the "exactly once" guarantee is structural, not
// mutex-based.
enum class ShutdownRequest : uint8_t {
    None,
    TransferComplete,  // fast teardown, no GOING_TO_SLEEP (contract)
    SleepWithNotice,   // SLEEP command — emit GOING_TO_SLEEP first
};
static volatile ShutdownRequest s_shutdownRequest = ShutdownRequest::None;
static volatile uint32_t lastActivityMs = 0;
static ConnectivityMode s_connectivityMode = ConnectivityMode::ColdBoot;
static uint32_t s_modeStartMs = 0;

// Awake-path button state (see handleButtonWhileAwake). `s_buttonArmed` marks a
// press being measured; `s_awaitButtonRelease` blanks the pad after a press has
// been classified so a still-held button cannot immediately re-fire.
static bool s_buttonArmed = false;
static bool s_awaitButtonRelease = false;

// Deferred Wi-Fi / scan work. CONNECT / START_AP / HOTSPOT / SCAN_WIFI must NOT
// run on the NimBLE host task: its stack is only ~4 KB (see
// CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE), and `logger::log` alone parks ~1 KB of
// arrays on the frame. Blocking Wi-Fi connect + NVS + mDNS + HTTP start on that
// task overflows the stack right after STA_GOT_IP (corrupted backtrace). Mirror
// the ShutdownRequest pattern: GATT onWrite only queues; loop() executes.
enum class PendingWifiOp : uint8_t {
    None,
    Connect,
    StartAp,
    Hotspot,
    ScanWifi,
};
static volatile PendingWifiOp s_pendingWifiOp = PendingWifiOp::None;
static String s_pendingWifiSsid;
static String s_pendingWifiPassword;
// Set from NimBLE onDisconnect; consumed in loop() to tear down Wi-Fi/HTTP/mDNS
// when the app leaves. Also aborts an in-flight CONNECT that finishes after the
// central is already gone.
static volatile bool s_bleCentralGone = false;

// Any Command write proves the app is still there, so it defers the idle
// timeout. Registered as bleConnectivity's ActivityCallback so the PING
// keep-alive — answered inside onWrite and deliberately never routed to
// handleBleCommand — still resets the timer. Without this a heartbeating app
// was deep-slept out from under after cfg::IDLE_TIMEOUT_MS, which is exactly
// what the heartbeat exists to prevent (feature.md §2).
void noteBleActivity() { lastActivityMs = millis(); }

// Flag Wi-Fi teardown for loop(). Must not touch WiFi/HTTP/mDNS here.
void noteBleCentralDisconnected() { s_bleCentralGone = true; }

// Drop HTTP + mDNS + Wi-Fi after the BLE central leaves. BLE advertising is
// already restarted inside onDisconnect — only the LAN path goes down.
static void tearDownWifiAfterBleDisconnect() {
    LOG_INFO(TAG_SYS, "BLE central gone — disconnecting Wi-Fi / HTTP / mDNS");
    // Cancel any CONNECT/SCAN still queued for the departed session.
    s_pendingWifiOp = PendingWifiOp::None;
    s_pendingWifiSsid = "";
    s_pendingWifiPassword = "";
    httpServer::stop();
    mdnsManager::stop();
    if (wifiManager::getMode() != wifiManager::WifiMode::IDLE) {
        wifiManager::disconnect();
    }
    // BLE advertising already restarted in onDisconnect; restore blue blink.
    rgbLed::onWifiIdle(/*bleCentralConnected=*/false);
}

static void processBleCentralDisconnect() {
    if (!s_bleCentralGone) {
        return;
    }
    s_bleCentralGone = false;
    tearDownWifiAfterBleDisconnect();
}

// True if the central left while a blocking Wi-Fi op was running on loop().
// Caller must not leave Wi-Fi/HTTP up for a ghost session.
static bool abortWifiIfCentralGone(const char* opLabel) {
    if (!s_bleCentralGone) {
        return false;
    }
    s_bleCentralGone = false;
    LOG_WARNING(TAG_SYS, "%s finished after BLE central left — dropping Wi-Fi",
                opLabel);
    tearDownWifiAfterBleDisconnect();
    return true;
}

// One-shot Wi-Fi scan → single NETWORKS:<csv> notify. Shared by the SCAN_WIFI
// command handler and the boot-time provisioning_strategy fallback path.
// SSID scratch lives in BSS — a 20-entry String array on the stack is unsafe on
// the Arduino loop task once scan + logger frames are nested.
static void emitNetworksScanNotify() {
    static String ssids[cfg::WIFI_SCAN_MAX_NETWORKS];
    rgbLed::onWifiProvisioning();  // green blink while scanning
    size_t n = wifiManager::scanNetworks(ssids, cfg::WIFI_SCAN_MAX_NETWORKS);
    size_t budget = bleConnectivity::maxNotifyPayload()
                  - strlen(cfg::BLE_PAYLOAD_NETWORKS)
                  - 1;
    bleConnectivity::notifyNetworks(
        wifiManager::buildNetworksCsv(ssids, n, budget));
    // After scan: solid green if still associated, else restore BLE visual.
    if (wifiManager::getMode() == wifiManager::WifiMode::STA ||
        wifiManager::getMode() == wifiManager::WifiMode::HOTSPOT ||
        wifiManager::getMode() == wifiManager::WifiMode::AP) {
        rgbLed::onWifiConnected();
    } else {
        rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
    }
}

// Queue radio-heavy work for loop(). Returns false if a prior op is still
// pending (caller should emit WIFI_FAILED). Store credentials before flipping
// `s_pendingWifiOp` so loop() never observes a half-written slot.
static bool queueWifiOp(PendingWifiOp op, const String& ssid = "",
                        const String& password = "") {
    if (s_pendingWifiOp != PendingWifiOp::None) {
        LOG_WARNING(TAG_BLE, "Wi-Fi op busy — rejecting new request");
        return false;
    }
    s_pendingWifiSsid = ssid;
    s_pendingWifiPassword = password;
    s_pendingWifiOp = op;
    return true;
}

// Runs on the Arduino loop task (8 KB stack) — safe for blocking Wi-Fi + HTTP.
// Shared STA/AP/HOTSPOT success path: stack up, notify the central, paint LED.
static void finalizeWifiBringUp(const char* connectedModeLabel) {
    mdnsManager::start();
    httpServer::start();
    bleConnectivity::onWifiUp();
    rgbLed::onWifiConnected();
    bleConnectivity::notifyConnected(connectedModeLabel);
    bleConnectivity::notifyWifiReady(wifiManager::getIPAddress());
}

static void processPendingWifiOp() {
    PendingWifiOp op = s_pendingWifiOp;
    if (op == PendingWifiOp::None) {
        return;
    }
    const String ssid = s_pendingWifiSsid;
    const String password = s_pendingWifiPassword;
    s_pendingWifiOp = PendingWifiOp::None;
    s_pendingWifiSsid = "";
    s_pendingWifiPassword = "";

    switch (op) {
        case PendingWifiOp::Connect:
            LOG_INFO(TAG_BLE, "CONNECT executing: %s", ssid.c_str());
            rgbLed::onWifiProvisioning();
            if (wifiManager::connectSTA(ssid, password)) {
                if (abortWifiIfCentralGone("CONNECT")) {
                    break;
                }
                wifiManager::saveCredentials(ssid, password);
                finalizeWifiBringUp("STA");
            } else {
                rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case PendingWifiOp::StartAp:
            LOG_INFO(TAG_BLE, "START_AP executing");
            rgbLed::onWifiProvisioning();
            if (wifiManager::startSoftAP()) {
                if (abortWifiIfCentralGone("START_AP")) {
                    break;
                }
                finalizeWifiBringUp("AP");
            } else {
                rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case PendingWifiOp::Hotspot:
            LOG_INFO(TAG_BLE, "HOTSPOT executing: %s", ssid.c_str());
            rgbLed::onWifiProvisioning();
            if (wifiManager::connectHotspot(ssid, password)) {
                if (abortWifiIfCentralGone("HOTSPOT")) {
                    break;
                }
                wifiManager::saveCredentials(ssid, password);
                finalizeWifiBringUp("HOTSPOT");
            } else {
                rgbLed::onWifiIdle(bleConnectivity::isCentralConnected());
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case PendingWifiOp::ScanWifi:
            emitNetworksScanNotify();
            break;

        case PendingWifiOp::None:
            break;
    }
}

void handleBleCommand(const String& command) {
    rgbLed::flashCommand();  // ~100 ms white flash on any Command write
                             // (esp32_spec.md §4.5.6 / §6). PING never reaches here
                             // — it short-circuits inside BleConnectivity::onWrite,
                             // where it emits its own flashCommand(). One flash per
                             // write in either path; the "exactly once per write"
                             // §6 assertion holds.
    // Activity promotion: any command that reaches us means the app did
    // something app-level. PING is short-circuited inside onWrite at
    // BleConnectivity.cpp and never reaches this callback, so it cannot
    // promote — it is a link-level heartbeat (it still defers the idle
    // timeout via noteBleActivity). If we are inside the long-press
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
        case bleCommandParser::CommandType::CONNECT:
            LOG_INFO(TAG_BLE, "CONNECT command: %s", cmd.ssid.c_str());
            // Empty SSID ⇒ malformed: reject BEFORE touching the radio per
            // gatt-profile.yaml lines 43-49 / feature.md §6. Catches
            // `CONNECT:`, `CONNECT::pw` (parser guard leaves ssid empty), and
            // any other malformed payload.
            if (cmd.ssid.length() == 0) {
                bleConnectivity::notifyWifiFailed();
                break;
            }
            if (!queueWifiOp(PendingWifiOp::Connect, cmd.ssid, cmd.password)) {
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::START_AP:
            LOG_INFO(TAG_BLE, "START_AP command");
            if (!queueWifiOp(PendingWifiOp::StartAp)) {
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::HOTSPOT:
            LOG_INFO(TAG_BLE, "HOTSPOT command: %s", cmd.ssid.c_str());
            if (!queueWifiOp(PendingWifiOp::Hotspot, cmd.ssid, cmd.password)) {
                bleConnectivity::notifyWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::SCAN_WIFI:
            // Queue for loop(): scan builds a 20-SSID result set and must not
            // nest on the NimBLE host stack (see PendingWifiOp comment).
            if (!queueWifiOp(PendingWifiOp::ScanWifi)) {
                // Still emit the empty-networks sentinel so the app unblocks.
                bleConnectivity::notifyNetworks("");
            }
            break;

        case bleCommandParser::CommandType::STATUS: {
            // Non-mutating snapshot — MUST NOT change currentMode or radio.
            LOG_INFO(TAG_BLE, "STATUS query → TRANSPORT:%s",
                     wifiManager::transportKind());
            bleConnectivity::notifyTransport(wifiManager::transportKind());
            break;
        }

        case bleCommandParser::CommandType::GET_PREF: {
            const char* value = wifiManager::provisioningStrategyString();
            LOG_INFO(TAG_BLE, "GET_PREF → PREF:%s", value);
            bleConnectivity::notifyPref(value);
            break;
        }

        case bleCommandParser::CommandType::SET_PREF: {
            // Unknown values are rejected silently (no PREF: echo).
            if (wifiManager::setProvisioningStrategy(cmd.value)) {
                bleConnectivity::notifyPref(wifiManager::provisioningStrategyString());
            }
            break;
        }

        case bleCommandParser::CommandType::TRANSFER_COMPLETE:
            LOG_INFO(TAG_BLE, "TRANSFER_COMPLETE command, requesting radio shutdown");
            s_shutdownRequest = ShutdownRequest::TransferComplete;
            break;

        case bleCommandParser::CommandType::SLEEP:
            LOG_INFO(TAG_BLE, "SLEEP command, requesting noticed shutdown");
            // `lastActivityMs` was already reset at the top of this callback,
            // satisfying "SLEEP resets the inactivity timer before the
            // sequence runs" (feature.md §2) and eliminating the
            // timer-vs-teardown race.
            s_shutdownRequest = ShutdownRequest::SleepWithNotice;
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
    pinMode(static_cast<int>(BUTTON_GPIO), INPUT_PULLUP);

    if (digitalRead(static_cast<int>(BUTTON_GPIO)) != LOW) {
        return buttonPress::PressPhase::Short;
    }

    buttonPress::begin(/*held=*/true);
    buttonPress::PressPhase phase = buttonPress::PressPhase::Idle;
    while (phase == buttonPress::PressPhase::Idle) {
        delay(cfg::BUTTON_DEBOUNCE_MS);
        phase = buttonPress::poll(digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW);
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
    rgbLed::fadeToSleep();  // sim shows the magenta fade too (esp32_spec.md §4.5.11)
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
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    // Deliberately ahead of initLogger(): the button is released long before
    // Serial/BLE/Wi-Fi/camera init finishes, so classification has to happen
    // first and the outcome is logged further down. Costs nothing on a cold
    // boot and at most BUTTON_LONG_PRESS_MS on a held press.
    const esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
    const bool ext1Wake = (cause == ESP_SLEEP_WAKEUP_EXT1);
    const buttonPress::PressPhase wakePhase =
        ext1Wake ? classifyWakePress() : buttonPress::PressPhase::Idle;
    if (wakePhase == buttonPress::PressPhase::Long) {
        // Anchor the advertising window on the threshold-crossing instant,
        // which is *now* — classifyWakePress() returns the moment the 2 s
        // threshold is crossed, while the button is still held. Subtracting
        // the threshold means a 4 s hold still yields a full 120 s window.
        s_modeStartMs = millis() - cfg::BUTTON_LONG_PRESS_MS;
    }
#endif

    // RGB status LED: init + brief blocking white boot flash BEFORE
    // initLogger() (esp32_spec.md §4.5.1) so the LED satisfies the AC "no
    // other init output required from the LED". The "rgb: boot flash" /
    // "rgb: init ok" log lines emitted inside RgbLed run before Serial is
    // open, so logger::log() early-returns (Logger.cpp:78) and they are
    // silently dropped on real hardware; the later "rgb: self-test verdict"
    // line is logged after initLogger() and is captured. Behavior of the
    // LED (the actual white flash) is unaffected.
    rgbLed::init();
    rgbLed::set(rgbLed::State::BootFlash);  // blocking 150 ms white flash

    initLogger();

    bleConnectivity::init();
    bleConnectivity::setCommandCallback(handleBleCommand);
    bleConnectivity::setActivityCallback(noteBleActivity);
    bleConnectivity::setDisconnectCallback(noteBleCentralDisconnected);

    // Boot Wi-Fi policy (v2 provisioning_strategy):
    //   rejoin_first (default): autoReconnect(); on failure → auto SCAN_WIFI.
    //   scan_first: skip reconnect; emit NETWORKS: immediately.
    const wifiManager::ProvisioningStrategy strategy =
        wifiManager::getProvisioningStrategy();
    if (strategy == wifiManager::ProvisioningStrategy::SCAN_FIRST) {
        LOG_INFO(TAG_SYS, "provisioning_strategy=scan_first — scanning now");
        emitNetworksScanNotify();
    } else if (wifiManager::hasStoredCredentials()) {
        LOG_INFO(TAG_SYS, "Stored credentials found, attempting auto-reconnect");
        rgbLed::onWifiProvisioning();
        if (wifiManager::autoReconnect()) {
            finalizeWifiBringUp("STA");
            LOG_INFO(TAG_SYS, "Auto-reconnect successful");
        } else {
            LOG_WARNING(TAG_SYS,
                        "Auto-reconnect failed — falling back to SCAN_WIFI + BLE advertising");
            bleConnectivity::notifyWifiFailed();
            emitNetworksScanNotify();
        }
    } else {
        LOG_INFO(TAG_SYS, "No stored credentials, starting BLE advertising");
    }

    // Always advertise so the app can connect over BLE — whether we auto-reconnected
    // (IDLE state = advertising + HTTP ready) or are waiting for provisioning.
    bleConnectivity::startAdvertising();
    rgbLed::onBleAdvertisingStart();  // LED → advertising blink (esp32_spec.md §4.5.3)

#if defined(RGB_LED_FORCE_SELFTEST_FAIL)
    const bool camOk = false;  // test seam: force self-test failure (§4.5.2 / §6)
#else
    const bool camOk = camera::init();
#endif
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
        simulateDeepSleep();  // rgbLed::fadeToSleep() runs at its top (§4.5.11)
        operationalBootCount++;
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        capturePhoto();
        // The sim has no real BLE central: advertising is the appropriate rest
        // state after a simulated wake (esp32_spec.md §4.5.11). Pump tick() so
        // the non-blocking advertising blink animates and logs.
        rgbLed::onBleAdvertisingStart();
        rgbLed::tick();
    }
#else
    // `cause` / `wakePhase` were resolved at the top of setup(); acting on the
    // classification is deferred to here so capturePhoto() runs after
    // camera::init() and the logs land after initLogger().
    if (ext1Wake) {
        LOG_INFO(TAG_SYS, "[BOOT] EXT1 wakeup, count=%ld", static_cast<long>(operationalBootCount));
        if (wakePhase == buttonPress::PressPhase::Long) {
            s_connectivityMode = ConnectivityMode::LongPressWindow;
            LOG_INFO(TAG_SYS,
                     "Long-press wake: BLE advertising window active "
                     "(%lu ms budget)",
                     static_cast<unsigned long>(cfg::BLE_ADVERTISING_WINDOW_MS));
            // Skip photo capture on long-press.
        } else {
            s_connectivityMode = ConnectivityMode::PhotoWake;
            capturePhoto();
        }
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

#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
// Serve the button while the device is awake. EXT1 only fires from deep sleep,
// so without this the button is dead for the whole IDLE_TIMEOUT_MS window that
// follows every wake — press #1 works, presses #2..n do nothing until the
// device sleeps again.
//
// Non-blocking by construction: buttonPress::poll() is millis()-based, so
// calling it once per loop() iteration keeps HTTP being served instead of
// spinning like the wake-path classifier does.
//   short press -> capture a photo
//   long press  -> start BLE advertising if it isn't already running
void handleButtonWhileAwake() {
    const bool held = digitalRead(static_cast<int>(BUTTON_GPIO)) == LOW;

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
        if (bleConnectivity::isAdvertising()) {
            LOG_INFO(TAG_BLE, "Long press: BLE already advertising, nothing to do");
        } else {
            LOG_INFO(TAG_BLE, "Long press: starting BLE advertising");
            bleConnectivity::startAdvertising();
            rgbLed::onBleAdvertisingStart();  // LED → advertising blink (§4.5.3)
        }
        // Re-anchor the window so the user gets a full budget from this press.
        // Only meaningful in LongPressWindow mode; the ColdBoot / PhotoWake
        // idle timeout is longer and must not be shortened by a long press.
        if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
            s_modeStartMs = millis();
        }
    } else {
        LOG_INFO(TAG_SYS, "Short press: capturing photo");
        capturePhoto();
        // Same activity promotion handleBleCommand() applies: a deliberate
        // capture is user activity, so it lifts the session out of the 2-min
        // advertising window and onto the full idle timeout.
        if (s_connectivityMode == ConnectivityMode::LongPressWindow) {
            s_connectivityMode = ConnectivityMode::PhotoWake;
            LOG_INFO(TAG_SYS,
                     "Short press during advertising window: promoting to full connectivity mode");
        }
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
    httpServer::stop();
    mdnsManager::stop();
    wifiManager::disconnect();
    bleConnectivity::stopAdvertising();
    NimBLEDevice::deinit(true);
    rgbLed::setRGB(0, 0, 0);  // all channels dark entering sleep (esp32_spec.md §4.5.9)
    LOG_INFO(TAG_BLE, "Radios shutdown complete");
    configureExt1Wakeup();
    enterDeepSleep();  // logs "Entering deep sleep", Serial.flush(),
                       // esp_deep_sleep_start()
}

// Pre-sleep shutdown with notice (inactivity timeout + SLEEP command only,
// per gatt-profile.yaml:50-55). Emits `GOING_TO_SLEEP` on the Status
// characteristic, takes a bounded flush window (`cfg::SLEEP_NOTIFY_FLUSH_MS`)
// so the notify reaches the air, then tears down and sleeps.
static void enterDeepSleepWithNotice() {
    rgbLed::fadeToSleep();  // blocking magenta fade, ~255 ms (esp32_spec.md §4.5.8)
    LOG_INFO(TAG_SYS, "Emitting GOING_TO_SLEEP before deep sleep");
    bleConnectivity::notifyStatus(cfg::BLE_PAYLOAD_GOING_TO_SLEEP);
    delay(cfg::SLEEP_NOTIFY_FLUSH_MS);  // bounded; see Config.h comment
    shutdownRadiosAndDeepSleep();
}
#endif

// cppcheck-suppress unusedFunction
void loop() {
#if !(defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION)
    rgbLed::tick();  // pump non-blocking animations (advertising blink /
                     // command-flash auto-revert) — esp32_spec.md §4.3 / §4.4
    handleButtonWhileAwake();
    httpServer::handleClient();
    // BLE central left → drop Wi-Fi before processing a queued CONNECT that
    // belonged to the departed session.
    processBleCentralDisconnect();
    // Drain deferred CONNECT / START_AP / HOTSPOT / SCAN_WIFI off the NimBLE
    // host task (see PendingWifiOp). Must run before idle-timeout checks so a
    // just-queued provision is not raced by deep sleep.
    processPendingWifiOp();

    switch (s_shutdownRequest) {
        case ShutdownRequest::TransferComplete:
            // No GOING_TO_SLEEP on this path (contract: the notice is only
            // for inactivity-timeout + SLEEP, per gatt-profile.yaml:50-55).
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

    if (millis() - lastActivityMs > cfg::IDLE_TIMEOUT_MS) {
        LOG_INFO(TAG_SYS, "Idle timeout reached, entering deep sleep with notice");
        enterDeepSleepWithNotice();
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
            // No GOING_TO_SLEEP here either — contract lists only
            // inactivity-timeout + SLEEP as notice triggers.
            rgbLed::setRGB(0, 0, 0);  // instant dark, no fade (esp32_spec.md §4.5.10)
            shutdownRadiosAndDeepSleep();
        }
    }
#endif
}
