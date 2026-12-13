#ifndef EVENT_BUS_H
#define EVENT_BUS_H

#include <Arduino.h>

#include <cstddef>
#include <cstdint>

#include "BatteryModel.h"

// One fan-out for every device→app notification, across both transports.
//
// THE BLE STATUS TOKEN IS THE CANONICAL FORM. The BLE wire format does not
// change; the SSE payload is a PROJECTION of the token (see
// contracts/ble/gatt-profile.yaml "THIS VOCABULARY IS THE CANONICAL FORM" and
// contracts/http/openapi.yaml `GET /events`). That is what lets the app run one
// parser over both transports, and what lets a token added here later reach
// Wi-Fi with no contract change on the HTTP side.
//
// SINKS SELF-GATE; this module never consults transport state. A sink is called
// unconditionally and is responsible for being a no-op when its transport is
// down. That is deliberately stronger than asking for the active transport: it
// has no TOCTOU against BLE teardown, needs no cross-module dependency, and is
// correct by construction inside the SWITCH:ble coexistence window.
//
// LINKS NEITHER NimBLE NOR ESPAsyncWebServer. Sinks are injected function
// pointers, the same inversion used by logger::setLogStreamSink and
// httpServer::setTransportKindProvider, and for the same reason: PlatformIO does
// not compile src/ into `pio test`, so an extern from a lib/ module would fail
// to link every unit-test env touching this library.
namespace eventBus {

// Emit one canonical token on every registered transport.
void publish(const String& token);
void publishBattery(battery::Snapshot snapshot);

// Typed wrappers, name-for-name with bleConnectivity's, so migrating a call
// site is a namespace swap and nothing else.
void publishConnected(const String& mode);
void publishWifiFailed();
void publishWifiReady(const String& ip);
void publishNetworks(const String& csv);
void publishTransport(const String& kind);
void publishCameraSettings(const String& csv);
// `CLOCK:<csv>` — gatt-profile.yaml; reply to GET_CLOCK and to an accepted
// SET_CLOCK:.
void publishClock(const String& csv);
void publishSwitching(const String& kind);
void publishSwitchFailed(const String& kind);
void publishGoingToSleep();

// SEPARATE FROM publish() ON PURPOSE, and this must stay that way.
// bleConnectivity::notifyPhotoResult performs the subscribed check AND the
// notify under ONE NotifyGate acquisition, because the Core-1 photo task calls
// it while Core 0 can be inside teardown(); a decomposed check-then-notify pair
// is a cross-core use-after-free on the GATT server. So the BLE half is the
// unmodified notifyPhotoResult, and this only adds the SSE half — encoded on
// the caller's stack, since PHOTO:<id> / PHOTO_FAILED are digits-only and need
// neither escaping nor the shared buffer.
void publishPhotoResult(bool ok, uint32_t id);

// Emits the canonical token on the BLE Status characteristic. Must be the
// unmodified bleConnectivity::notifyStatus.
using TokenSink = void (*)(const String& token);
// Must be the unmodified bleConnectivity::notifyPhotoResult — see above.
using PhotoResultSink = void (*)(bool ok, uint32_t id);
// Emits one already-encoded StatusEvent JSON object on the SSE `status` event.
using JsonSink = void (*)(const char* json, size_t len);

void setBleSink(TokenSink sink, PhotoResultSink photoSink);
void setSseSink(JsonSink sink);
// Both sinks cleared. Used by teardown paths and by the unit tests.
void clearSinks();

// Supplies `storage_free` for the connect snapshot and the heartbeat ONLY.
// Deliberately not read per event: the underlying figure needs the SD card
// lock, and taking it on every event would contend with the capture hot path.
// Unset → the field is omitted, which the contract defines as "unchanged".
using StorageFreeProvider = uint64_t (*)();
void setStorageFreeProvider(StorageFreeProvider provider);

// Render the connect snapshot: one StatusEvent carrying the active transport
// and storage_free. This is the SSE analogue of bleConnectivity::emitLinkReady
// and it is NOT optional — CONNECTED:/WIFI_READY:/TRANSPORT:wifi_* are all
// emitted before the HTTP surface starts, so no SSE client can ever observe
// them. Returns the number of bytes written (0 on overflow).
size_t renderSnapshot(char* out, size_t outSize, const char* transportKind);

// Encode one token as a StatusEvent JSON object. Exposed for the unit tests and
// for the heartbeat; publish() uses it internally.
size_t renderEvent(char* out, size_t outSize, const char* token, uint64_t storageFree,
                   bool withStorageFree);

}  // namespace eventBus

#endif
