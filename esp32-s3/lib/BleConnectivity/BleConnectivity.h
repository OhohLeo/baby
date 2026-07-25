#ifndef BLE_CONNECTIVITY_H
#define BLE_CONNECTIVITY_H

#include <Arduino.h>
#include <BLEServer.h>

#include <string>

namespace bleConnectivity {

void init();
void startAdvertising();
void stopAdvertising();
void notifyStatus(const String& payload);
void notifyConnected(const String& mode);
void notifyErrorWifi();
void notifyIpReady(const String& ip);
BLECharacteristic* getCommandCharacteristic();

using CommandCallback = void (*)(const String& command);
void setCommandCallback(CommandCallback callback);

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
