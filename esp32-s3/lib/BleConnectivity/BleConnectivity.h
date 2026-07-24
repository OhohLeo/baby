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

// --------------------------------------------------------------------------
// BLE log streaming surface
// --------------------------------------------------------------------------
// Thin wrappers over `bleLogStreaming::*` so the rest of the firmware and the
// Unity host tests can stay coupled to a single BLE namespace. The Log
// Control opcode decode, idempotency, and (later commits) refuse-streaming
// below MTU 256, the `log_ble_stream` FreeRTOS task, and the disconnect
// teardown live in lib/BleConnectivity/BleLogStreaming.{h,cpp}.
//
// See feature.md §2 / contracts/ble/gatt-profile.yaml for the normative
// on-wire semantics mirrored here.

// Decodes a single Log Control opcode (incoming app write). Idempotent
// START/STOP per the pinned table; 0x02–0xFF → WARNING + ignore.
void onLogControlWrite(uint8_t opcode);

// True while the device is emitting Log Stream notifications.
bool isLogStreaming();

// Test-only reset of the streaming flag (mirrors resetLinkReadyForTest).
void resetLogStreamingForTest();

}

#endif
