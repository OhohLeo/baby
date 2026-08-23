#ifndef BLE_CONNECTIVITY_H
#define BLE_CONNECTIVITY_H

#include <Arduino.h>
#include <NimBLEDevice.h>

#include <string>

namespace bleConnectivity {

void init();
void startAdvertising();
void stopAdvertising();
// Full teardown for R2 #1 inactive-radio full teardown (esp32_spec §4.3):
// after a successful ble→wifi switch, stop advertising, gracefully disconnect
// any connected central, stop log streaming, release the NimBLE controller
// + host, and flip s_initialized=false so a subsequent init() rebuilds the
// GATT server on a wifi→ble switch. The caller has already emitted
// TRANSPORT:wifi_* (no Status notify here). Safe to call from loop() only.
void teardown();

// True while the advertiser is running. Lets callers implement "start it if it
// isn't already" without re-entering startAdvertising(), whose payload setup is
// additive (see the comment on startAdvertising's implementation).
bool isAdvertising();
// True between init() and teardown() — i.e. while the NimBLE controller is
// alive. Guards operations that are only legal with BT down, such as
// WiFi.setSleep(WIFI_PS_NONE) (see finalizeWifiBringUp in src/main.cpp).
bool isInitialized();
void notifyStatus(const String& payload);
void notifyConnected(const String& mode);
void notifyWifiFailed();
void notifyWifiReady(const String& ip);
// Wi-Fi scan result — emits `NETWORKS:<csv>` on the Status characteristic.
// An empty `csv` produces the literal `"NETWORKS:"` (zero-networks sentinel
// per gatt-profile.yaml's NETWORKS:<csv> empty-tail rule / feature.md §2).
void notifyNetworks(const String& csv);
// TRANSPORT:<kind> — reply to STATUS (non-mutating).
void notifyTransport(const String& kind);
// SWITCHING:<kind> — emitted on the Status characteristic when a
// SWITCH:<kind> request is accepted and the new transport is being brought
// up. Kind is the switch target ("ble" | "wifi"). feature.md §2.3 step 3.
void notifySwitching(const String& kind);
// SWITCH_FAILED:<kind> — emitted when a switch cannot complete (unknown kind,
// LINK_READY timeout, NVS-creds-missing, in-flight work rejection, etc.); the
// device reverts to the prior active transport and re-emits TRANSPORT:<old>.
// feature.md §2.3 step 5 / §2.3.1.
void notifySwitchFailed(const String& kind);
// PHOTO:<id> — unpadded decimal identifier after a durable capture.
// CAM:<csv> — the camera settings now in force. Emitted in reply to GET_CAM,
// and to a SET_CAM: that was ACCEPTED. A rejected SET_CAM: emits nothing, so
// the absence of this notify is the rejection signal (gatt-profile.yaml).
void notifyCameraSettings(const String& csv);

void notifyPhoto(uint32_t id);
// PHOTO_FAILED — capture attempt failed; no identifier exists.
void notifyPhotoFailed();
// Emit exactly one capture outcome (`PHOTO:<id>` or `PHOTO_FAILED`), and only
// when a central has the Status CCCD enabled. Callers on the Core-1 photo task
// MUST use this rather than the isStatusSubscribed() + notifyPhoto*() pair:
// the check and the notify run under one teardown gate, closing the window
// where Core 0 frees the characteristics between the two calls.
void notifyPhotoResult(bool ok, uint32_t id);
// True while a central has the Status CCCD enabled (notifications/indications).
bool isStatusSubscribed();
// After Wi-Fi STA/AP is connecting or up: renegotiate toward
// BLE_WIFI_COEX_* (100–200 ms, latency 4) so ARP/HTTP get RF time alongside GATT.
void onWifiUp();
// When Wi-Fi drops while a central remains: same intervals, latency 0 (snappier).
void onWifiDown();
// Byte budget for ONE notification: `clamp(negotiatedMTU, 23u, 512u) - 3`.
// The negotiated MTU is the cached value maintained by
// `bleLogStreaming::onNegotiatedMtu` (fed from onConnect / onMTUChange). The
// 23 floor is the BLE ATT default MTU; the 512 cap mirrors
// `cfg::BLE_MTU_TARGET`. The `-3` accounts for the ATT header (signed by the
// contract — gatt-profile.yaml line 17).
size_t maxNotifyPayload();
NimBLECharacteristic* getCommandCharacteristic();

using CommandCallback = void (*)(const String& command);
void setCommandCallback(CommandCallback callback);

// Invoked on every Command write that proves the app is alive, including the
// PING keep-alive that is answered here and never reaches CommandCallback.
// Lets the owner reset its inactivity timer without the app-level side effects
// of a real command (see the PING branch in CommandCallbackHandler::onWrite).
using ActivityCallback = void (*)();
void setActivityCallback(ActivityCallback callback);

// Invoked from ServerCallbacks::onDisconnect after log-stream teardown and
// before advertising resumes. Owner should only set a flag — heavy Wi-Fi /
// HTTP / mDNS teardown runs on loop() (same rule as ShutdownRequest).
using DisconnectCallback = void (*)();
void setDisconnectCallback(DisconnectCallback callback);

// True while at least one GATT central is connected (NimBLE peer count > 0).
bool isCentralConnected();

void emitLinkReady();
bool isLinkReadyEmitted();
void resetLinkReadyForTest();
bool trySetLinkReadyForTest();
bool isPingPayload(const std::string& value);

// BLE log streaming (Log Control decode, the `log_ble_stream` task, the ring
// buffer and the disconnect teardown) lives in BleLogStreaming.{h,cpp} — this
// TU only wires the characteristics and their callbacks to it. Callers and
// tests include BleLogStreaming.h and use `bleLogStreaming::*` directly.

}  // namespace bleConnectivity

#endif
