#ifndef BLE_LOG_STREAMING_H
#define BLE_LOG_STREAMING_H

#include <cstddef>
#include <cstdint>

// BLE log streaming subsystem.
//
// On-wire contract (NORMATIVE, see feature.md §2 and
// contracts/ble/gatt-profile.yaml):
//   - Log Control characteristic (a1b2c3d4-...567b): app→device uint8 opcode
//       START = 0x01, STOP = 0x00; 0x02–0xFF unknown → WARNING + ignore.
//       Idempotent: START while streaming = INFO no-op; STOP while idle = INFO
//       no-op.
//   - Log Stream characteristic (a1b2c3d4-...567c): device→app UTF-8 newline-
//       terminated JSON log lines, one notify() per line.
//   - MTU: target 512; refuse streaming if negotiated MTU < 256.
//
// BleConnectivity::init() is the only authorized caller of init();
// everything else is called from the BLE write handlers (Log Control +
// Log Stream CCCD) which live in BleConnectivity.cpp and forward here.

namespace bleLogStreaming {

// Allocates subsystem state (no-op until the log_ble_stream task is added in
// a later commit). Safe to call repeatedly.
void init();

// Decode a single Log Control opcode byte. Implements the idempotency +
// unknown-opcode semantics pinned in feature.md §2 / gatt-profile.yaml.
// Idempotent START-while-streaming and STOP-while-idle are INFO no-ops; an
// unknown opcode (0x02–0xFF) is logged WARNING and ignored.
void onLogControlWrite(uint8_t opcode);

// Reflects the operational streaming flag driven by START/STOP opcodes.
bool isLogStreaming();

// Programmatic start/stop — emitted by the opcode handler; exposed so tests
// can drive the state without a char write.
void startLogStreaming();
void stopLogStreaming();

// Test-only reset of streaming state. Mirrors the
// `resetLinkReadyForTest` pattern in BleConnectivity.
void resetForTest();

}  // namespace bleLogStreaming

#endif  // BLE_LOG_STREAMING_H