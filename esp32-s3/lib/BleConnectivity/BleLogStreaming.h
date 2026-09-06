#ifndef BLE_LOG_STREAMING_H
#define BLE_LOG_STREAMING_H

#include <cstddef>
#include <cstdint>

// Forward declaration — the impl TU pulls in the real NimBLECharacteristic
// header; users of this public API only carry the pointer around.
class NimBLECharacteristic;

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

// Allocates subsystem state: the BLE log ring mutex, head/tail indices, and
// the `log_ble_stream` FreeRTOS task (4096 B stack, core 0, priority 1). The
// task reads the Log Stream characteristic once per iteration when both
// `isLogStreaming()` and a central has subscribed via the Log Stream CCCD.
// Idempotent: the second invocation only refreshes `pLogStreamChar` (mutex +
// task are kept allocated for the device's lifetime; the disconnect teardown
// zeroes head/tail + flags instead, see `onDisconnect()`).
// `pLogStreamChar` must outlive the device's BLE GATT session (it is owned by
// BleConnectivity::init()).
void init(NimBLECharacteristic* pLogStreamChar);

// Mirrors the Log Stream CCCD's "central subscribed" state. The stream task
// gates `notify()` on this flag so it never notifies an unsubscribed peer.
// Calls from `NimBLECharacteristicCallbacks::onSubscribe` on the Log Stream
// characteristic (which NimBLE fires when a client writes the auto-created
// 0x2902 CCCD).
void onStreamCccdEnabled(bool enabled);

// Disconnect teardown (§3.b Disconnect semantics): flips streaming off, clears
// the central-subscribed flag, zeroes MTU (so a stale value doesn't fool the
// next central's START path), and drops the BLE log ring buffer's head/tail.
// Called from `ServerCallbacks::onDisconnect` BEFORE the existing
// `startAdvertising()` so notifications never bleed into the previous
// central once a fresh link is established.
void onDisconnect();

// Wi-Fi handoff / deep-sleep: drop the cached Log Stream characteristic so the
// stream task cannot notify() a pointer that NimBLEDevice::deinit() frees.
void clearStreamCharacteristic();

// --- Transport-agnostic emitter seam --------------------------------------
//
// The ring, the drop-oldest eviction, the destructive drain and the busy
// handshake are all transport-independent, and the exclusivity invariant
// (src/Transport.cpp) guarantees AT MOST ONE log consumer is ever live — while
// a wifi_* transport is active the BLE stack is deinitialised, and vice versa.
// So there is one ring with one destructive drain, and the output side is
// pluggable: BLE notify while BLE is up, SSE `log_stream` while Wi-Fi is.
//
// A second ring was rejected: it would be 4096 B of .bss that can never be
// concurrently useful, and it would duplicate the two hardest-won pieces of
// this file (the eviction policy and the teardown handshake).

// Emit one complete log line. The line is newline-terminated, as the BLE
// contract requires; an emitter whose transport does not want that trailing
// byte (SSE — see contracts/http/openapi.yaml) strips it itself rather than
// changing the drain. The buffer is MUTABLE for exactly that reason: rewriting
// one byte in place beats copying a 512-byte line to drop it. Returns false for "could not send", which the drain
// counts as a drop exactly like a failed notify().
using LineEmitter = bool (*)(char* line, size_t len);

// Install the output side. `maxLineBytes` replaces the negotiated-MTU input to
// the fragment cap; pass 0 to keep the BLE behaviour of deriving it from the
// negotiated MTU. Installing a second emitter replaces the first — which is
// correct, because two can never legitimately be live at once.
void attachEmitter(LineEmitter emitter, size_t maxLineBytes);

// COMPARE-AND-CLEAR, and that is load-bearing. bleConnectivity::teardown()
// detaches the BLE emitter, and the SWITCH:ble TIMEOUT path runs that teardown
// while the Wi-Fi transport is still up and still serving a live SSE log feed
// (src/Transport.cpp — the switch fails, Wi-Fi was never dropped). An
// unconditional clear there would silently kill a log feed on a link nothing
// touched. Detaching only when the caller's own emitter is the installed one
// makes that impossible.
void detachEmitter(LineEmitter emitter);

// Drive the streaming flag from a transport that has no Log Control opcode.
// There is no HTTP parity for Log Control by contract
// (contracts/http/openapi.yaml), so the SSE side opts in through `?logs=1`
// listener presence instead — the analogue of the BLE CCCD subscribe.
void setStreamingEnabled(bool enabled);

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

// Public accessor for the cached negotiated MTU. Used by
// `bleConnectivity::maxNotifyPayload()` (Wi-Fi provisioning `NETWORKS:<csv>`
// truncation budget per gatt-profile.yaml's Log Stream notes) and by the existing
// refuse-below-256 START guard indirectly via this same cached value.
uint16_t getNegotiatedMtu();

// Reflects the operational streaming flag driven by START/STOP opcodes.
bool isLogStreaming();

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
// (for the ring-buffer overflow test). `drainOneLogLineForTest` performs a
// single synchronous dequeue + truncate+`\n` cap step so the fragment-size
// contract (`min(MTU,512)-3`, trailing `\n`) can be asserted without driving
// the FreeRTOS stream task. Always administer `resetForTest()` at
// setUp/tearDown.
void setNegotiatedMtuForTest(uint16_t mtu);
// Thin alias over the public `getNegotiatedMtu()` so existing Unity
// references in test_ble_connectivity.cpp keep compiling. Retained for
// backward compatibility only — new code should call `getNegotiatedMtu()`.
inline uint16_t getNegotiatedMtuForTest() { return getNegotiatedMtu(); }
unsigned long getDroppedLinesForTest();
bool drainOneLogLineForTest(char* outBuf, size_t outSize, size_t* outWritten);

// Test-only reset of streaming state. Mirrors the
// `resetLinkReadyForTest` pattern in BleConnectivity.
void resetForTest();

}  // namespace bleLogStreaming

#endif  // BLE_LOG_STREAMING_H