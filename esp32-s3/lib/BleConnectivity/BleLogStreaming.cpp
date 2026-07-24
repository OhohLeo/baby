#include "BleLogStreaming.h"

#include "Config.h"
#include "Logger.h"

#include <atomic>

namespace bleLogStreaming {

// Streaming-active flag. A single atomic makes START/STOP re-entrancy-safe
// per the pinned idempotency semantics (feature.md §2 Behaviour): a duplicate
// START writes the same flag true (no log-cursor reset — the BLE ring buffer
// is drop-oldest and has no cursor to reset) and the stream task reads the
// flag non-blockingly.
static std::atomic<bool> s_bleStreaming{false};

void init() {
    // No-op in this commit: the BLE ring buffer and the `log_ble_stream`
    // FreeRTOS task are added in subsequent commits. Kept so callers can
    // start wiring init() into BleConnectivity::init() early without churn.
}

void onLogControlWrite(uint8_t opcode) {
    switch (opcode) {
        case cfg::BLE_LOG_OPCODE_START:
            if (s_bleStreaming.load()) {
                // Idempotent no-op: no cursor reset; just INFO per the pin.
                LOG_INFO(TAG_BLE, "Start ignored: already streaming");
            } else {
                s_bleStreaming.store(true);
            }
            break;

        case cfg::BLE_LOG_OPCODE_STOP:
            if (!s_bleStreaming.load()) {
                // Idempotent no-op while idle.
                LOG_INFO(TAG_BLE, "Stop ignored: not streaming");
            } else {
                s_bleStreaming.store(false);
            }
            break;

        default:
            // WRITE-class characteristic cannot NACK (write-without-response-class
            // per feature.md §2 / gatt-profile.yaml). WARNING + ignore.
            LOG_WARNING(TAG_BLE, "Unknown log opcode 0x%02X",
                        static_cast<unsigned int>(opcode));
            break;
    }
}

bool isLogStreaming() {
    return s_bleStreaming.load();
}

void startLogStreaming() {
    s_bleStreaming.store(true);
}

void stopLogStreaming() {
    s_bleStreaming.store(false);
}

void resetForTest() {
    s_bleStreaming.store(false);
}

}  // namespace bleLogStreaming