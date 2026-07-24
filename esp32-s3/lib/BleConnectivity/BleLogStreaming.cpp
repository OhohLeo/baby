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

// Negotiated MTU cached on `ServerCallbacks::onConnect` /
// `ServerCallbacks::onMtuChanged` (Bluedroid's
// `BLEServer::getPeerMTU(connId)` + `param->mtu.mtu` respectively). The Log
// Control START handler refuses streaming if this is < BLE_MTU_MIN_STREAMING
// (256); the `log_ble_stream` task uses it to compute the per-notify fragment
// cap `min(mtu, 512) - 3`.
static std::atomic<uint16_t> s_negotiatedMtu{0};

void init() {
    // No-op in this commit: the BLE ring buffer and the `log_ble_stream`
    // FreeRTOS task are added in subsequent commits. Kept so callers can
    // start wiring init() into BleConnectivity::init() early without churn.
}

void onNegotiatedMtu(uint16_t mtu) {
    s_negotiatedMtu.store(mtu);
}

void onLogControlWrite(uint8_t opcode) {
    switch (opcode) {
        case cfg::BLE_LOG_OPCODE_START: {
            if (s_bleStreaming.load()) {
                // Idempotent no-op: no cursor reset; just INFO per the pin.
                LOG_INFO(TAG_BLE, "Start ignored: already streaming");
                break;
            }
            // Refuse-below-256 guard (feature.md §2 MTU + gatt-profile.yaml
            // service-level comment). Streaming NOT turned on; the frag-cap
            // invariant cannot be satisfied below the floor. The warning is
            // emitted through LOG_WARNING; at this point s_bleStreaming is
            // still false so it will not enqueue into the BLE ring buffer
            // (no recursion concern).
            const uint16_t mtu = s_negotiatedMtu.load();
            if (mtu < cfg::BLE_MTU_MIN_STREAMING) {
                LOG_WARNING(TAG_BLE, "Start refused: MTU %u < %u",
                            static_cast<unsigned int>(mtu),
                            static_cast<unsigned int>(cfg::BLE_MTU_MIN_STREAMING));
                break;
            }
            s_bleStreaming.store(true);
            break;
        }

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

void setNegotiatedMtuForTest(uint16_t mtu) {
    s_negotiatedMtu.store(mtu);
}

uint16_t getNegotiatedMtuForTest() {
    return s_negotiatedMtu.load();
}

void resetForTest() {
    s_bleStreaming.store(false);
    s_negotiatedMtu.store(0);
}

}  // namespace bleLogStreaming