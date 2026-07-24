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
// START/STOP per the pinned table; 0x02–0xFF → WARNING + ignore; START
// refuses streaming (WARNING) if the cached negotiated MTU is below 256.
void onLogControlWrite(uint8_t opcode);

// True while the device is emitting Log Stream notifications.
bool isLogStreaming();

// Enqueue a complete, already-formatted log line into the BLE log ring buffer
// (drop-oldest on overflow). Called by `logger::log()` as the third sink
// after Serial and the SD ring; no log format fork — the payload is the same
// `json_line` string Serial/SD emit. Self-checks `isLogStreaming()` and
// short-circuits when idle.
void logStreamingEnqueue(const char* data, size_t len);

// Test-only entry points for the cached negotiated MTU (mirrors the
// trySetLinkReadyForTest / resetLinkReadyForTest pattern): let a Unity host
// test pin a known MTU value so the refuse-below-256 START path fires without
// a live BLE link.
void setNegotiatedMtuForTest(uint16_t mtu);
uint16_t getNegotiatedMtuForTest();

// Test-only: drop-oldest eviction count (for the ring-buffer overflow test).
unsigned long getDroppedLinesForTest();

// Test-only: synchronous dequeue + truncate+`\n` cap of the next queued log
// line. Used by Unity host tests to assert fragment-size contract invariants
// (`min(MTU,512)-3` byte cap, payload ends in `\n`) without driving the
// FreeRTOS stream task.
bool drainOneLogLineForTest(char* outBuf, size_t outSize, size_t* outWritten);

// Test-only reset of the streaming flag (mirrors resetLinkReadyForTest).
void resetLogStreamingForTest();

}

#endif
