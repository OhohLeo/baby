#ifndef HTTP_SERVER_H
#define HTTP_SERVER_H

#include <Arduino.h>

#include "BatteryModel.h"

namespace httpServer {

void start();
void stop();
bool isRunning();

// Pump the deferred work this server owns, from loop() only. Replaces
// handleClient(): the AsyncTCP task serves requests on its own core now, so
// nothing here touches a socket. It resolves the paused requests (see
// CaptureHandler and the preview ladder), emits the SSE heartbeat, and refreshes
// the cached SD free space. Cheap and safe to call when the server is stopped.
void tick();

// Invoked on every HTTP request that proves the app is alive (health/status/
// upload/etc). Lets the owner reset its inactivity timer without BLE PING.
using ActivityCallback = void (*)();
void setActivityCallback(ActivityCallback callback);

// Invoked at the top of GET /photos/{id}, before the JPEG stream starts.
// Lets main.cpp re-assert WIFI_PS_NONE for the bulk transfer: the link is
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

// Outcome of a `POST /bluetooth` request, mapped to the status codes pinned in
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

// Backend for `POST /bluetooth` — HTTP parity for the BLE `SWITCH:<kind>`
// opcode. Injected by main.cpp for the same link-time reason as
// TransportKindProvider. Runs on the AsyncTCP task (Core 1), NOT loopTask — the
// handler may only queue Wi-Fi work, never perform it, and the state it writes
// must be atomic. Unset → the route answers 503.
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

// Backend for `POST /capture` — HTTP parity for the BLE `CAPTURE` opcode.
//
// NON-BLOCKING: this only runs the in-flight gate and STARTS the attempt. It
// must not wait for the Core-1 worker. The handler runs on the AsyncTCP task,
// and blocking there stalls every other connection on the device — including
// the SSE keep-alive — for the whole capture. The request is paused instead and
// resolved from loop() once the probe below reports a result.
// `Ok` means "started", not "photographed".
using CaptureHandler = CaptureOutcome (*)();
void setCaptureHandler(CaptureHandler handler);

// Poll the started attempt. Returns false while it is still running; on true,
// `ok` and `id` carry the outcome, with `id` meaningful only when `ok`. Called
// from tick() on loopTask.
using CaptureResultProbe = bool (*)(bool& ok, uint32_t& id, uint32_t& takenAt);
void setCaptureResultProbe(CaptureResultProbe probe);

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
using BatteryProvider = battery::Snapshot (*)();
void setBatteryProvider(BatteryProvider provider);
// Same cached provider and encoder used by GET /battery; no hardware access.
bool renderBattery(char* out, size_t capacity);

// True while a `POST /upload` is in flight (set on UPLOAD_FILE_START, cleared
// on UPLOAD_FILE_END / UPLOAD_FILE_ABORTED, and on stop() so a server torn
// down mid-upload cannot latch it). Used by the SWITCH handler's
// in-flight-work rejection (feature.md
// §2.3.1 Lock/Busy — HTTP 409 {"error":"UPLOAD_IN_PROGRESS"}; BLE
// SWITCH_FAILED:<kind>) and by permission "no transport change mid-upload".
bool isUploading();

// Start/stop the SSE log feed. Injected rather than calling bleLogStreaming
// directly: that header lives beside BleConnectivity, and depending on it would
// drag NimBLE into this library's compile path and break every unit-test env
// that links it — the same reason the handlers above are injected.
// `true` attaches sseLogLine to the shared log ring and enables streaming.
using LogStreamControl = void (*)(bool enable);
void setLogStreamControl(LogStreamControl control);

// The SSE side of the shared log ring, passed to bleLogStreaming::attachEmitter
// by the wiring layer. Strips the BLE transport's trailing newline so the
// payload matches LogStreamEvent exactly. Never logs — it would re-enter the
// ring the line just came off.
bool sseLogLine(char* line, size_t len);

// Emit one already-encoded StatusEvent JSON object on the SSE `status` event.
// Registered with eventBus::setSseSink so every device notification reaches a
// Wi-Fi listener; a no-op when the server is down or nobody is attached, which
// is what lets the event bus call its sinks unconditionally.
void sendStatusEvent(const char* json, size_t len);

// --- Device clock (contracts/http/openapi.yaml `/clock`, `ClockState`) ------
//
// PURE helpers behind GET/POST /clock and X-Photo-Taken-At, exposed so the
// unit suite can pin them against the contract without a socket.

// `{"set":true,"utc":<u>,"utc_offset":<o>}` when known with valid values, else
// `{"set":false}` (utc / utc_offset ABSENT, never defaulted). Returns the
// length, or 0 when it does not fit.
size_t renderClockState(bool known, uint32_t utc, int16_t utcOffset, char* out, size_t n);

// The two POST /clock query values; nullptr means the parameter is absent.
// Both required, both strict (clockCodec). Outputs untouched on failure.
bool parseClockQuery(const char* utc, const char* utcOffset, uint32_t& outUtc, int16_t& outOffset);

// The X-Photo-Taken-At value (`^[0-9]{1,10}$`), or false — header ABSENT — for
// 0 (undated) or anything outside the contract window. Never `0`.
bool formatTakenAtHeader(uint32_t takenAt, char* out, size_t n);

}  // namespace httpServer

#endif
