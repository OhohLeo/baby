#include "CommandSurface.h"

#include <atomic>

#include "BatteryMonitor.h"
#include "BleCommandParser.h"
#include "BleConnectivity.h"
#include "BleLogStreaming.h"
#include "CameraHandler.h"
#include "CameraSettingsCodec.h"
#include "CaptureService.h"
#include "ClockCodec.h"
#include "Config.h"
#include "EventBus.h"
#include "HttpServer.h"
#include "Logger.h"
#include "PowerSession.h"
#include "RgbLed.h"
#include "Transport.h"
#include "USBMscManager.h"
#include "WallClock.h"
#include "WifiManager.h"

namespace commands {

namespace {

// Render and notify the settings in force. Used by GET_CAM and by an accepted
// SET_CAM: — both answer with the same full payload, because the device may
// clamp a value whose wire range is wider than the fitted sensor supports and
// the app must never have to guess what actually took.
void notifyCameraSettings() {
    char csv[cameraCodec::CSV_BUF_SIZE];
    if (cameraCodec::formatCsv(camera::settings(), csv, sizeof(csv)) == 0) {
        // formatCsv returns 0 rather than emitting a truncated token: half a
        // csv would parse as a settings change on the app side.
        LOG_ERROR(TAG_CAM, "camera settings csv would not fit — no CAM: notify");
        return;
    }
    eventBus::publishCameraSettings(String(csv));
}

// Render and notify the clock state now in force. Used by GET_CLOCK and by an
// accepted SET_CLOCK: — the echo is built from wallClock::now(), not from the
// request, so the app sees what the device actually adopted. Runs on the
// NimBLE host task: a 48-byte stack buffer and no I/O (wallClock defers its
// NVS / RTC writes to loop()).
void notifyClock() {
    const wallClock::State st = wallClock::now();
    char csv[cfg::CLOCK_CSV_BUF_SIZE];
    if (clockCodec::formatClockCsv(st.known, st.utc, st.offset, csv, sizeof(csv)) == 0) {
        LOG_ERROR(TAG_BLE, "clock csv would not fit — no CLOCK: notify");
        return;
    }
    eventBus::publishClock(String(csv));
}

}  // namespace

// Any Command write proves the app is still there, so it defers the idle
// timeout. Registered as bleConnectivity's ActivityCallback, which onWrite
// invokes for EVERY write — including the PING keep-alive, answered inside
// onWrite and deliberately never routed to handleBleCommand. Without this a
// heartbeating app was deep-slept out from under after cfg::IDLE_TIMEOUT_MS,
// which is exactly what the heartbeat exists to prevent (feature.md §2).
//
// It is also the ONLY Idle → BleActive transition, which is why the callback
// must fire on every write and not just on PING: emitting `TRANSPORT:ble` here
// closes the gap that `wifiManager::transportKind()` only filled with
// `wifi_*|idle`, and it is what makes the SWITCH:ble no-op guard and HTTP
// `current_transport` describe the channel the app is actually using rather
// than reporting `idle` over a live BLE link.
void noteBleActivity() {
    power::noteActivity();
    transport::promoteIdleToBle("first BLE activity");
    // The advertising window bounds WAITING FOR SOMEONE TO CONNECT, and ends
    // when they do (feature.md §2). Any write — PING included, which is why
    // this lives here and not in handleBleCommand (PING short-circuits inside
    // onWrite and never reaches it) — proves a live session, so the session
    // graduates to the full connectivity idle timeout. Without this, a
    // heartbeat-only session kept LongPressWindow's stale s_modeStartMs and
    // slept INSTANTLY, notice-free, the moment the central dropped.
    power::promoteToPhotoWake("BLE activity during advertising window");
}

// Same role as noteBleActivity for the LAN path — HTTP traffic also counts as
// liveness so an actively-used device is not deep-slept while BLE is quiet.
void noteHttpActivity() {
    power::noteActivity();
    // A phone pulling photos over Wi-Fi has no BLE link at all
    // (exclusivity invariant), so HTTP traffic is the only thing that can
    // prove the AP is still wanted. No-ops unless the current mode is AP.
    wifiManager::noteWifiActivity();
}

// Injected into GET /photos/{id}: lift any residual modem sleep before the
// bulk JPEG stream. finalizeWifiBringUp now asserts PS_NONE unconditionally
// after BLE teardown, so this is belt-and-braces for any future bring-up
// path that forgets — modem naps are pure added latency on a 100+ KB
// transfer. Guarded HERE, not in the HttpServer library —
// esp_wifi_set_ps(WIFI_PS_NONE) with the BT controller alive is illegal
// (see finalizeWifiBringUp), and only main sees both radios.
// disablePowerSave() only logs on an actual transition, so the per-GET
// re-assert stays quiet.
void assertPhotoTransferPower() {
    if (!bleConnectivity::isInitialized()) {
        wifiManager::disablePowerSave();
    }
}

void handleBleCommand(const String& command) {
    rgbLed::flashCommand();  // ~100 ms yellow flash on any Command write
                             // (esp32_spec.md §4.5.6 / §6). PING never reaches here
                             // — it short-circuits inside BleConnectivity::onWrite,
                             // where it emits its own flashCommand(). One flash per
                             // write in either path; the "exactly once per write"
                             // §6 assertion holds.
    // BleConnectivity::onWrite already invoked the ActivityCallback for this
    // write (every write, PING included), so lastActivityMs, the
    // Idle → BleActive promotion AND the LongPressWindow → PhotoWake
    // promotion (see noteBleActivity) are all done by the time we get here.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse(command);

    switch (cmd.type) {
        case bleCommandParser::CommandType::CONNECT:
            LOG_INFO(TAG_BLE, "CONNECT command: %s", cmd.ssid.c_str());
            // Empty SSID ⇒ malformed: reject BEFORE touching the radio per
            // gatt-profile.yaml's CONNECT: parsing rules / feature.md §6. Catches
            // `CONNECT:`, `CONNECT::pw` (parser guard leaves ssid empty), and
            // any other malformed payload.
            if (cmd.ssid.length() == 0) {
                eventBus::publishWifiFailed();
                break;
            }
            if (!transport::queueConnect(cmd.ssid, cmd.password)) {
                eventBus::publishWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::HOTSPOT:
            LOG_INFO(TAG_BLE, "HOTSPOT command: %s", cmd.ssid.c_str());
            if (!transport::queueHotspot(cmd.ssid, cmd.password)) {
                eventBus::publishWifiFailed();
            }
            break;

        case bleCommandParser::CommandType::SCAN_WIFI:
            // Queue for loop(): scan builds a 20-SSID result set and must not
            // nest on the NimBLE host stack (see PendingWifiOp comment).
            if (!transport::queueScan()) {
                // Still emit the empty-networks sentinel so the app unblocks.
                eventBus::publishNetworks("");
            }
            break;

        case bleCommandParser::CommandType::STATUS: {
            // Non-mutating snapshot — MUST NOT change currentMode or radio.
            // Reports the active transport including the `ble` kind
            // (activeTransportKind) — `wifiManager::transportKind()` only
            // emits `wifi_*|idle` and never `ble` (esp32_spec §4.1 gap).
            // Mid-switch, after the app subscribed on the new link but before
            // loop() finalised: answer `ble` — that is the transport this
            // central is about to own, and the Wi-Fi one is on its way out.
            const char* kind =
                transport::bleSwitchLinkReady() ? "ble" : transport::activeTransportKind();
            LOG_INFO(TAG_BLE, "STATUS query → TRANSPORT:%s", kind);
            eventBus::publishTransport(kind);
            break;
        }

        case bleCommandParser::CommandType::CAPTURE:
            if (capture::isInFlight() || capture::isQueued()) {
                LOG_WARNING(TAG_CAM, "CAPTURE ignored — capture already in flight");
            } else {
                LOG_INFO(TAG_BLE, "CAPTURE command queued");
                capture::queue();
            }
            break;

        case bleCommandParser::CommandType::GET_BATTERY:
            eventBus::publishBattery(batteryMonitor::snapshot());
            break;

        case bleCommandParser::CommandType::GET_CAM:
            notifyCameraSettings();
            break;

        case bleCommandParser::CommandType::SET_CAM: {
            // Overlay onto a COPY: a rejected value must leave the device
            // exactly as it was, and camera::applySettings() re-validates
            // anyway. Rejection is silent by contract — no CAM: notify — so
            // the app learns of it by the reply never arriving, and confirms
            // with GET_CAM.
            camera::Settings next = camera::settings();
            if (!cameraCodec::applyKeyValue(next, cmd.ssid.c_str(), cmd.value.c_str())) {
                LOG_WARNING(TAG_CAM, "SET_CAM rejected — unknown key or value: %s=%s",
                            cmd.ssid.c_str(), cmd.value.c_str());
                break;
            }
            if (!camera::applySettings(next)) {
                LOG_WARNING(TAG_CAM, "SET_CAM rejected — settings not applied");
                break;
            }
            LOG_INFO(TAG_CAM, "SET_CAM %s=%s applied", cmd.ssid.c_str(), cmd.value.c_str());
            notifyCameraSettings();
            break;
        }

        case bleCommandParser::CommandType::GET_CLOCK:
            notifyClock();
            break;

        case bleCommandParser::CommandType::SET_CLOCK: {
            // Rejection is SILENT by contract (gatt-profile.yaml SET_CLOCK:): no
            // CLOCK: notify and the clock unchanged — wallClock::set() validates
            // again and changes nothing on failure. The app never awaits the
            // echo (fire-and-forget on every connection), so nothing here may
            // block, and nothing depends on HTTP (coexistence starves Wi-Fi TCP
            // while BLE is connected).
            uint32_t utc = 0;
            int16_t offset = 0;
            if (!clockCodec::parseSetClockArgs(cmd.value.c_str(), utc, offset) ||
                !wallClock::set(utc, offset)) {
                LOG_WARNING(TAG_BLE, "SET_CLOCK rejected: %s", cmd.value.c_str());
                break;
            }
            notifyClock();
            break;
        }

        case bleCommandParser::CommandType::TRANSFER_COMPLETE:
            LOG_INFO(TAG_BLE, "TRANSFER_COMPLETE command, requesting radio shutdown");
            power::requestShutdown(power::ShutdownRequest::TransferComplete);
            break;

        case bleCommandParser::CommandType::SLEEP:
            LOG_INFO(TAG_BLE, "SLEEP command, requesting noticed shutdown");
            // `lastActivityMs` was already reset at the top of this callback,
            // satisfying "SLEEP resets the inactivity timer before the
            // sequence runs" (feature.md §2) and eliminating the
            // timer-vs-teardown race.
            power::requestShutdown(power::ShutdownRequest::SleepWithNotice);
            break;

        case bleCommandParser::CommandType::SWITCH: {
            // feature.md §2.1.1 / §2.3: SWITCH:<kind> switches the active
            // transport; kind ∈ ble|wifi. Order of rejections:
            //   1. unknown kind → SWITCH_FAILED:<kind> (no state change)
            //   2. no-op (target == active) → ack TRANSPORT:<active>
            //   3. in-flight work (capture OR upload busy) → SWITCH_FAILED:<kind>
            //      without aborting the op (feature.md §2.3.1 Lock/Busy, §5 #8)
            //   4. re-entrant (switch already pending) → SWITCH_FAILED:<kind>
            //      without aborting the in-flight switch (§2.3.1, §5 #7)
            // Then queue the switch and emit SWITCHING:<kind>.
            const String& kind = cmd.value;
            if (kind == "ble") {
                // §5 commit #6: SWITCH:ble bounded LINK_READY wait. If BLE is
                // already the active transport, this is the §2.3 step-2 no-op.
                if (transport::isBleActive()) {
                    eventBus::publishTransport("ble");
                    break;
                }
                // In-flight work — reject (Lock/Busy) without aborting the op.
                if (transport::transportCaptureOrUploadInFlight()) {
                    eventBus::publishSwitchFailed("ble");
                    break;
                }
                // Re-entrancy: another switch already pending — reject without
                // aborting the in-flight switch (feature.md §2.3.1). HTTP path
                // surfaces this as 409 {"error":"SWITCH_IN_PROGRESS"} (§5 #12).
                if (transport::transportSwitchPending()) {
                    eventBus::publishSwitchFailed("ble");
                    break;
                }
                // Tear-down + re-advertise + bounded LINK_READY wait happens
                // in processPendingSwitch() (no WiFi ops from the NimBLE host
                // task). emit SWITCHING:ble and set the pending state.
                transport::beginBleSwitch();
                break;
            }
            if (kind != "wifi") {
                eventBus::publishSwitchFailed(kind);
                break;
            }
            // No-op: switching to the already-active transport acks with
            // TRANSPORT:<old_kind> directly (feature.md §2.3 step 2).
            if (transport::isWifiTransport()) {
                eventBus::publishTransport(transport::activeTransportKind());
                break;
            }
            // In-flight work — reject (Lock/Busy) without aborting the op.
            if (transport::transportCaptureOrUploadInFlight()) {
                eventBus::publishSwitchFailed("wifi");
                break;
            }
            // Re-entrancy: another switch already pending — reject this request
            // without aborting the in-flight switch. queueWifiOp would also
            // refuse a second wifi bring-up; this guard is the contract-level
            // re-entrancy rejection that also covers the wifi→ble race.
            if (transport::transportSwitchPending()) {
                eventBus::publishSwitchFailed("wifi");
                break;
            }
            // SWITCH:wifi cannot be honoured any more: it used to mean "rejoin
            // the stored network", and nothing is stored. Refuse it outright
            // rather than emitting SWITCHING: and failing a tick later — the
            // contract's unknown-<kind> branch already establishes
            // SWITCH_FAILED with no preceding SWITCHING and no state change.
            // Wi-Fi is reached with CONNECT:<ssid>:<password> instead, which the
            // app sends after a SCAN_WIFI.
            LOG_INFO(TAG_BLE, "SWITCH:wifi refused — Wi-Fi needs credentials, send CONNECT:");
            eventBus::publishSwitchFailed("wifi");
            break;
        }

        default:
            LOG_WARNING(TAG_BLE, "Unknown command type");
            break;
    }
}

// `POST /bluetooth` backend — HTTP parity for the BLE SWITCH:<kind> opcode
// (contracts/http/openapi.yaml `/bluetooth`, feature.md §2.3.1 / §5 #12).
// Runs on loopTask via WebServer::handleClient, so it may queue Wi-Fi work
// directly. The rejection ORDER mirrors the BLE SWITCH arm exactly — unknown
// kind, then no-op, then in-flight work, then re-entrancy — so the two
// transports cannot disagree about what a given request means.
//
// This is the only way back to BLE once a SWITCH:wifi has torn the radio down:
// at that point the BLE command surface is gone by design and HTTP is the sole
// remaining channel.
httpServer::TransportSwitchOutcome handleTransportSwitchRequest(const String& kind) {
    if (kind != "ble" && kind != "wifi") {
        return httpServer::TransportSwitchOutcome::UnknownKind;
    }
    const bool wantBle = (kind == "ble");

    // 2. No-op — target is already the active transport.
    if (wantBle ? transport::isBleActive() : transport::isWifiTransport()) {
        return httpServer::TransportSwitchOutcome::AlreadyActive;
    }
    // 3. In-flight work — reject without aborting the op.
    if (capture::isInFlight()) {
        return httpServer::TransportSwitchOutcome::CaptureInProgress;
    }
    if (httpServer::isUploading()) {
        return httpServer::TransportSwitchOutcome::UploadInProgress;
    }
    // 4. Re-entrancy — a switch is already in flight.
    if (transport::transportSwitchPending()) {
        return httpServer::TransportSwitchOutcome::SwitchInProgress;
    }

    if (wantBle) {
        // One path for every origin (STA or hotspot, with or without a
        // central): BLE comes up beside the kept Wi-Fi and the switch completes
        // on the app's subscribe — or times out leaving Wi-Fi untouched.
        transport::beginBleSwitch();
        return httpServer::TransportSwitchOutcome::Switching;
    }
    // Same as the BLE arm above: there is no stored network to return to, and
    // this surface has no way to carry credentials. Fail the request outright.
    LOG_INFO(TAG_SYS, "transport switch to wifi refused — Wi-Fi needs credentials, send CONNECT:");
    return httpServer::TransportSwitchOutcome::Failed;
}

// Bring the NimBLE stack up and wire its callbacks (setup path).
void startBleStack() {
    bleConnectivity::init();
    bleConnectivity::setCommandCallback(handleBleCommand);
    bleConnectivity::setActivityCallback(noteBleActivity);
    bleConnectivity::setDisconnectCallback(transport::noteBleCentralDisconnected);
    // The BLE half of the notification fan-out. notifyPhotoResult is passed
    // VERBATIM as its own sink rather than being decomposed: it does the
    // subscribed check and the notify under one NotifyGate, and the Core-1 photo
    // task calls it while Core 0 can be inside teardown().
    eventBus::setBleSink(bleConnectivity::notifyStatus, bleConnectivity::notifyPhotoResult);
}

/**
 * Backend for `POST /sleep` — HTTP parity for the BLE `SLEEP` opcode, which is
 * what lets a phone on Wi-Fi put the device to sleep without first walking it
 * back to BLE.
 *
 * Records the request and returns; `loop()` runs the sequence on its next tick
 * (see the ShutdownRequest note at the top of this file). Doing it inline would
 * free the BLE/Wi-Fi stacks from inside the HTTP callback that is still holding
 * the client socket, and `esp_deep_sleep_start()` never returns, so the 200
 * would never reach the wire.
 *
 * The one refusal: a USB host holding the SD volume. Cutting power with a dirty
 * FAT cache mounted is the corruption path this firmware can actually control,
 * and an explicit request does not make it safe — the idle path declines for the
 * same reason (see the mscBusy gate in loop()). Note the BLE `SLEEP` opcode does
 * NOT make this check; widening it is out of scope here, and USB_MSC=1 is not a
 * default build.
 *
 * Nothing else is refused. In particular a live Wi-Fi surface does NOT block this: the
 * idle-sleep suppression exists so a phone pulling photos is not cut off
 * mid-transfer, but this request arrives over that very AP and is the user
 * asking for exactly this. The deferred-shutdown switch in loop() runs before
 * that gate, so the bypass is structural rather than a special case here.
 */
static httpServer::SleepOutcome handleHttpSleepRequest() {
    if (usbMsc::isMscActive()) {
        LOG_WARNING(TAG_HTTP, "POST /sleep refused: USB host holds the SD volume");
        return httpServer::SleepOutcome::Refused;
    }
    LOG_INFO(TAG_HTTP, "POST /sleep accepted, requesting noticed shutdown");
    power::requestShutdown(power::ShutdownRequest::SleepWithNotice);
    return httpServer::SleepOutcome::Accepted;
}

// `POST /capture` backend — HTTP parity for the BLE CAPTURE opcode.
//
// NON-BLOCKING. It runs on the AsyncTCP task now, where waiting for the Core-1
// worker would stall every other connection on the device — including the SSE
// keep-alive — for the whole capture. The handler pauses the request instead and
// httpServer::tick() resolves it from loop() via the probe below.
// Attempt count at the moment the HTTP capture was started, so the probe can
// tell THIS attempt's result from a later one's. Both are touched only from
// handler/loop code on the two tasks that already share the pending slot.
static std::atomic<uint32_t> s_httpCaptureBaseline{0};

static httpServer::CaptureOutcome handleHttpCaptureStart() {
    // capture::isQueued() covers a BLE CAPTURE queued this tick but not yet
    // posted — the two surfaces share one Core-1 worker.
    if (capture::isInFlight() || capture::isQueued()) {
        return httpServer::CaptureOutcome::InFlight;
    }
    // Cleared before the request so a timed-out wait cannot report the PREVIOUS
    // attempt's id as this request's result.
    capture::resetLastResult();
    s_httpCaptureBaseline.store(capture::completedAttempts());
    if (!capture::request(/*waitForDone=*/false)) {
        return httpServer::CaptureOutcome::Failed;
    }
    return httpServer::CaptureOutcome::Ok;
}

// Poll the started attempt from loop(). `capture::request(false)` sets the
// in-flight latch synchronously before notifying the Core-1 task, so there is no
// window in which this could observe "not in flight" for an attempt that has not
// begun.
//
// The counter, not just the in-flight latch, decides WHOSE result this is. A
// button press landing between this attempt finishing and loop() polling would
// otherwise keep the latch set through a SECOND capture, and lastId() would then
// hand the HTTP client the button's photo id.
static bool probeHttpCaptureResult(bool& ok, uint32_t& id, uint32_t& takenAt) {
    const uint32_t completed = capture::completedAttempts();
    const uint32_t baseline = s_httpCaptureBaseline.load();
    if (completed == baseline) {
        return false;  // our attempt has not finished yet
    }
    if (completed > baseline + 1) {
        // A later attempt has already overwritten the result fields; ours is
        // unrecoverable. Report failure rather than another photo's id.
        ok = false;
        id = 0;
        takenAt = 0;
        return true;
    }
    ok = capture::lastOk();
    id = capture::lastId();
    takenAt = capture::lastTakenAt();
    return true;
}

// Start/stop the SSE log feed on the SHARED log ring. There is one ring and one
// destructive drain, and the exclusivity invariant guarantees only one consumer
// can be live — so this claims the emitter rather than adding a second reader.
static void controlSseLogStream(bool enable) {
    if (enable) {
        bleLogStreaming::attachEmitter(&httpServer::sseLogLine, cfg::BLE_LOG_APP_BUFFER_MAX);
        bleLogStreaming::setStreamingEnabled(true);
    } else {
        bleLogStreaming::setStreamingEnabled(false);
        bleLogStreaming::detachEmitter(&httpServer::sseLogLine);
    }
}

// Injected as function pointers rather than extern-linked: src/ is not compiled
// into `pio test`, so an extern reference from the HttpServer library would
// break every unit-test env that links it.
void wireHttpHandlers() {
    httpServer::setActivityCallback(noteHttpActivity);
    httpServer::setTransferPowerHook(assertPhotoTransferPower);
    httpServer::setTransportKindProvider(transport::activeTransportKind);
    httpServer::setTransportSwitchHandler(handleTransportSwitchRequest);
    httpServer::setCaptureHandler(handleHttpCaptureStart);
    httpServer::setCaptureResultProbe(probeHttpCaptureResult);
    httpServer::setLogStreamControl(controlSseLogStream);
    httpServer::setSleepHandler(handleHttpSleepRequest);
    httpServer::setBatteryProvider(batteryMonitor::snapshot);
    batteryMonitor::setPublisher(eventBus::publishBattery);
}

}  // namespace commands
