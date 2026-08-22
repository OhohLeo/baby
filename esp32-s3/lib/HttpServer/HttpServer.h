#ifndef HTTP_SERVER_H
#define HTTP_SERVER_H

#include <Arduino.h>

namespace httpServer {

void start();
void stop();
bool isRunning();
void handleClient();

// Invoked on every HTTP request that proves the app is alive (health/status/
// upload/etc). Lets the owner reset its inactivity timer without BLE PING.
using ActivityCallback = void (*)();
void setActivityCallback(ActivityCallback callback);

// Invoked at the top of GET /photos/{id}, before the JPEG stream starts.
// Lets main.cpp re-assert WIFI_PS_NONE for the bulk transfer: the SoftAP is
// first raised under WIFI_PS_MIN_MODEM (preferWifiCoex) and one bring-up
// path can reach a running server without ever lifting it — modem naps
// throttle exactly this endpoint's throughput. Injected (not called direct)
// because only main.cpp can apply the BLE-down guard: WiFi.setSleep with BT
// enabled is illegal, and this library must not link BleConnectivity.
// Unset → no-op.
using TransferPowerHook = void (*)();
void setTransferPowerHook(TransferPowerHook hook);

// Reports the active transport for `GET /status`.`current_transport`,
// including the `ble` kind that `wifiManager::transportKind()` cannot produce
// (esp32_spec §4.1). Injected rather than resolved via an `extern` to
// src/main.cpp: PlatformIO does not compile src/ into `pio test`, so an
// extern would fail to link every unit-test env that touches this library.
// Unset → the handler falls back to wifiManager::transportKind().
using TransportKindProvider = const char* (*)();
void setTransportKindProvider(TransportKindProvider provider);

// Outcome of a `POST /transport` request, mapped to the status codes pinned in
// contracts/http/openapi.yaml. Mirrors the BLE `SWITCH:<kind>` rejection order
// (feature.md §2.3.1): unknown kind → 400, no-op → 200 `state:"active"`,
// in-flight capture/upload → 409, re-entrant switch → 409, accepted → 200
// `state:"switching"`, everything else → 503.
enum class TransportSwitchOutcome : uint8_t {
    Switching,
    AlreadyActive,
    UnknownKind,
    SwitchInProgress,
    CaptureInProgress,
    UploadInProgress,
    Failed,
};

// Backend for `POST /transport` — HTTP parity for the BLE `SWITCH:<kind>`
// opcode. Injected by main.cpp for the same link-time reason as
// TransportKindProvider. Runs on the loopTask (WebServer::handleClient), so
// the handler may queue Wi-Fi work directly. Unset → the route answers 503.
//
// This route is what makes the wifi→ble direction reachable at all: once a
// `SWITCH:wifi` has torn BLE down, the BLE command surface is gone by design
// and HTTP is the only channel left to ask for it back.
using TransportSwitchHandler = TransportSwitchOutcome (*)(const String& kind);
void setTransportSwitchHandler(TransportSwitchHandler handler);

// Outcome of a `POST /capture` request: 200 `{"id":<n>}`, 409
// `CAPTURE_IN_PROGRESS`, 503 otherwise. Ok is the ONLY outcome that sets
// `outId` — a timed-out or failed attempt must not report the previous photo's
// id as this request's result.
enum class CaptureOutcome : uint8_t { Ok, InFlight, Failed };

// Backend for `POST /capture` — HTTP parity for the BLE `CAPTURE` opcode. The
// photo work itself lives on main.cpp's Core-1 worker; this handler blocks the
// loopTask on the rendezvous, which is why that wait feeds the task watchdog in
// slices. Injected for the same link-time reason as TransportSwitchHandler
// (src/ is not compiled into `pio test`). Unset → the route answers 503.
using CaptureHandler = CaptureOutcome (*)(uint32_t& outId);
void setCaptureHandler(CaptureHandler handler);

// Outcome of a `POST /sleep` request: 200 `{"status":"sleeping"}` or 500.
// `Refused` exists because a sleep request is not always safe to honour — a
// USB host holding the SD volume is the one case the device must not sleep
// through (dirty FAT cache + power cut = the corruption path we can control).
enum class SleepOutcome : uint8_t { Accepted, Refused };

// Backend for `POST /sleep` — HTTP parity for the BLE `SLEEP` opcode, so a
// phone on Wi-Fi can put the device to sleep without first walking it back to
// BLE. Injected by main.cpp for the same link-time reason as the handlers
// above (src/ is not compiled into `pio test`). Unset → the route answers 500.
//
// The backend only RECORDS the request — it must not sleep inline. See the
// deferred-shutdown note in src/main.cpp: tearing the radios down from inside
// a request callback would free the stack the callback is running on, and the
// response would never reach the wire.
using SleepHandler = SleepOutcome (*)();
void setSleepHandler(SleepHandler handler);

// True while a `POST /upload` is in flight (set on UPLOAD_FILE_START, cleared
// on UPLOAD_FILE_END / UPLOAD_FILE_ABORTED, and on stop() so a server torn
// down mid-upload cannot latch it). Used by the SWITCH handler's
// in-flight-work rejection (feature.md
// §2.3.1 Lock/Busy — HTTP 409 {"error":"UPLOAD_IN_PROGRESS"}; BLE
// SWITCH_FAILED:<kind>) and by permission "no transport change mid-upload".
bool isUploading();

}  // namespace httpServer

#endif
