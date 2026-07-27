#ifndef BLE_CONNECTIVITY_H
#define BLE_CONNECTIVITY_H

#include <Arduino.h>
#include <NimBLEDevice.h>

#include <string>

namespace bleConnectivity {

void init();
void startAdvertising();
void stopAdvertising();

// True while the advertiser is running. Lets callers implement "start it if it
// isn't already" without re-entering startAdvertising(), whose payload setup is
// additive (see the comment on startAdvertising's implementation).
bool isAdvertising();
void notifyStatus(const String& payload);
void notifyConnected(const String& mode);
void notifyErrorWifi();
void notifyIpReady(const String& ip);
NimBLECharacteristic* getCommandCharacteristic();

using CommandCallback = void (*)(const String& command);
void setCommandCallback(CommandCallback callback);

// Invoked on every Command write that proves the app is alive, including the
// PING keep-alive that is answered here and never reaches CommandCallback.
// Lets the owner reset its inactivity timer without the app-level side effects
// of a real command (see the PING branch in CommandCallbackHandler::onWrite).
using ActivityCallback = void (*)();
void setActivityCallback(ActivityCallback callback);

void emitLinkReady();
bool isLinkReadyEmitted();
void resetLinkReadyForTest();
bool trySetLinkReadyForTest();
bool isPingPayload(const std::string& value);

// BLE log streaming (Log Control decode, the `log_ble_stream` task, the ring
// buffer and the disconnect teardown) lives in BleLogStreaming.{h,cpp} — this
// TU only wires the characteristics and their callbacks to it. Callers and
// tests include BleLogStreaming.h and use `bleLogStreaming::*` directly.

}

#endif
