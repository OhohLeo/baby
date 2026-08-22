#pragma once

#include <Arduino.h>

#include "HttpServer.h"

// The contract-facing dispatch layer: BLE opcodes (contracts/ble/gatt-profile.yaml)
// and HTTP routes (contracts/http/openapi.yaml) translated onto the verbs that
// transport::, capture:: and power:: expose.
//
// This module owns NO state, deliberately. Everything here is a pure mapping
// from a wire-level request onto a domain call, which is what lets the BLE and
// HTTP arms of the same operation be checked against each other by reading one
// file — the rejection ORDER of SWITCH:<kind> and `POST /bluetooth` must match
// exactly, or the two transports would disagree about what a request means.
namespace commands {

// Bring the NimBLE stack up and wire its callbacks (setup path).
void startBleStack();

// Register the HTTP handler backends with lib/HttpServer. Injected as function
// pointers rather than extern-linked: src/ is not compiled into `pio test`, so
// an extern reference from the HttpServer library would break every unit-test
// env that links it.
void wireHttpHandlers();

// BLE Command characteristic write dispatch — bleConnectivity::CommandCallback.
void handleBleCommand(const String& command);

// Any Command write proves the app is still there, so it defers the idle
// timeout. Registered as bleConnectivity's ActivityCallback, which onWrite
// invokes for EVERY write — including the PING keep-alive. Also the ONLY
// Idle → BleActive transition.
void noteBleActivity();

// Same role as noteBleActivity for the LAN path — HTTP traffic also counts as
// liveness so an actively-used device is not deep-slept while BLE is quiet.
void noteHttpActivity();

// Injected into GET /photos/{id}: lift any residual modem sleep before the bulk
// JPEG stream.
void assertPhotoTransferPower();

// `POST /bluetooth` backend — HTTP parity for the BLE SWITCH:<kind> opcode.
// This is the only way back to BLE once Wi-Fi has torn the radio down: at that
// point the BLE command surface is gone by design and HTTP is the sole
// remaining channel. Also reachable from the physical long-press escape hatch.
httpServer::TransportSwitchOutcome handleTransportSwitchRequest(const String& kind);

}  // namespace commands
