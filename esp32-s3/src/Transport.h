#pragma once

#include <Arduino.h>

// Ownership of the ACTIVE control channel and of every path that changes it.
//
// This module answers one question — "which radio is the app talking to right
// now?" — and owns everything that can change the answer: the deferred Wi-Fi op
// queue (CONNECT / START_AP / HOTSPOT / SCAN_WIFI), the SWITCH:<kind> state
// machine (coexistence window), the teardown that follows a BLE central
// leaving, and the SoftAP surface lifetime.
//
// The `ActiveTransport`, `PendingWifiOp` and `PendingSwitch`
// enums are deliberately NOT exported: every legal transition has a named verb
// below, so no caller can put the state machine somewhere it does not expect to
// be.
namespace transport {

// Active transport, as the contract spells it: ble | wifi_sta | wifi_ap |
// wifi_hotspot | idle. Handed to httpServer::setTransportKindProvider() so
// `GET /status` reports `current_transport` consistently with the BLE
// TRANSPORT:<kind> emit — including the `ble` kind, which
// wifiManager::transportKind() cannot produce (esp32_spec §4.1 gap).
const char* activeTransportKind();

// True for any of the Wi-Fi kinds — the "is Wi-Fi the active control channel"
// test used by the SWITCH:wifi no-op ack and the teardown decision.
bool isWifiTransport();

// True iff a SWITCH is in flight. Used by the handleBleCommand SWITCH arm and
// the HTTP `POST /bluetooth` handler to reject a second switch mid-SWITCHING
// without aborting the in-flight one (feature.md §2.3.1 re-entrancy — BLE emits
// SWITCH_FAILED:<2nd-kind>; HTTP 409 {"error":"SWITCH_IN_PROGRESS"}).
bool transportSwitchPending();

// True iff a capture or an HTTP upload is in flight — feature.md §2.3.1
// Lock/Busy. A SWITCH:<kind> arriving while this is true is REJECTED: the
// in-flight op is NOT aborted, the active transport is unchanged, no
// SWITCHING: is emitted.
bool transportCaptureOrUploadInFlight();

bool isBleActive();

// Idle → BleActive promotion, emitting TRANSPORT:ble. The only transition a
// caller outside this module may drive directly, and the ONLY thing that ever
// produces the `ble` kind — which is the gap wifiManager::transportKind() could
// only fill with `wifi_*|idle`. No-ops unless the transport is currently Idle:
// a BLE write arriving during the narrow Wi-Fi establishing window must not
// yank the active transport away from Wi-Fi.
void promoteIdleToBle(const char* reason);

// Queue radio-heavy work for loop(). Each returns false if a prior op is still
// queued or in flight (caller should emit WIFI_FAILED). These must never be
// called from the NimBLE host task's own stack — that is the whole point of the
// queue.
bool queueConnect(const String& ssid, const String& password);
bool queueHotspot(const String& ssid, const String& password);
bool queueStartAp();
bool queueScan();

// True while a Wi-Fi op is queued or running. The physical/bench BLE escape
// hatch uses this to decide whether it has boot Wi-Fi work to cancel.
bool wifiWorkPendingOrActive();

// Drop queued AND in-flight Wi-Fi work (CONNECT / START_AP / HOTSPOT / scan).
// The one definition of "abandon the Wi-Fi op": every caller that takes the
// radio away from Wi-Fi goes through it, so the latch set can only ever be
// cleared as a whole.
void cancelPendingWifiWork();

// Enter the SWITCH:ble state machine: emit SWITCHING:ble and arm the bounded
// LINK_READY wait that processPendingSwitch() drives — Wi-Fi is KEPT and BLE
// comes up beside it until the app confirms on the new link. Shared verbatim
// by the BLE SWITCH arm and the HTTP `POST /bluetooth` handler so the two
// cannot drift.
void beginBleSwitch();

// True between the app's subscribe on the new BLE link and the loop() tick
// that finalises the switch: a STATUS answered in that gap must already say
// `ble` (the HTTP surface is on its way out), not the transport being left.
bool bleSwitchLinkReady();

// NimBLE onDisconnect hook — flags Wi-Fi teardown for loop(). Must not touch
// WiFi/HTTP/mDNS itself.
void noteBleCentralDisconnected();

// True while a SoftAP is up, its teardown is armed, or it is inside the
// post-teardown flush window. Suppresses the idle-sleep checks: a phone pulling
// photos is the device being USED, and under the exclusivity invariant there is
// no BLE heartbeat left to prove it.
bool softApSurfaceBusy();

// loop() pumps, in the order loop() must call them.
void processBleCentralDisconnect();
void processPendingWifiOp();
void processPendingSwitch();
void processSoftApLifetime();

}  // namespace transport
