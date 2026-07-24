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
// unknown opcode (0x02–0xFF) is logged WARNING and ignored. START also
// refuses streaming if the cached negotiated MTU is below the contract-pinned
// floor (BLE_MTU_MIN_STREAMING = 256), emitting WARNING and leaving streaming
// off.
void onLogControlWrite(uint8_t opcode);

// Cache the negotiated BLE MTU following a central connect. The Log Control
// START handler and the `log_ble_stream` task read this non-blockingly to
// enforce the refuse-below-256 guard and the `min(MTU,512)-3` fragment cap.
void onNegotiatedMtu(uint16_t mtu);

// Reflects the operational streaming flag driven by START/STOP opcodes.
bool isLogStreaming();

// Programmatic start/stop — emitted by the opcode handler; exposed so tests
// can drive the state without a char write.
void startLogStreaming();
void stopLogStreaming();

// Enqueue a complete, already-formatted log line (the same `json_line` pay-
// load Serial / SD emit from `logger::log()`) into the BLE log ring buffer.
// Drop-oldest on overflow: advances the tail past the oldest bytes until
// room exists for the whole line. Best-effort: never blocks the caller for
// more than ~10 ms on the ring mutex, and silently drops the line if room
// is unavailable (an unbuffered log line longer than the 4096 B ring cannot
// happen given the 400 B json_line cap in Logger.cpp).
// Self-checks `isLogStreaming()` and short-circuits when idle, so the cost
// of `logger::log()` while idle is one atomic load + nothing else.
void logStreamingEnqueue(const char* data, size_t len);

// Test-only entry points. `setNegotiatedMtuForTest` lets a Unity host test
// force a known negotiated MTU so the refuse-below-256 guard fires without a
// live BLE link. `getDroppedLinesForTest` reflects drop-oldest evictions
// (for the ring-buffer overflow test). Always administer `resetForTest()` at
// setUp/tearDown.
void setNegotiatedMtuForTest(uint16_t mtu);
uint16_t getNegotiatedMtuForTest();
unsigned long getDroppedLinesForTest();

// Test-only reset of streaming state. Mirrors the
// `resetLinkReadyForTest` pattern in BleConnectivity.
void resetForTest();

}  // namespace bleLogStreaming

#endif  // BLE_LOG_STREAMING_H