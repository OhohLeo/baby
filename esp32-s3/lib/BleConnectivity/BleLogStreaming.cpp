#include "BleLogStreaming.h"

#include "Config.h"
#include "Logger.h"

#include <Arduino.h>  // Serial.printf for the Serial-only drop warning
#include <array>
#include <atomic>
#include <cstring>

#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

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

// --- BLE log ring buffer (drop-oldest) --------------------------------------
// Mirrors the SD ring buffer record in `Logger.cpp:18-23` (mutex/head/tail
// byte ring). Sized to LOG_BLE_RING_BUFFER_SIZE = 4096 B so producer/consumer
// never exceeds the §3.b RAM budget (4096 + 512 + 4096 ≪ 512 KB per-feature).
// Overflow policy: overwrite the head over the tail (drop-oldest), advance
// the tail one byte at a time until the line fits. A drop counter emits a
// single Serial-only WARNING each time it crosses a 100-line boundary
// (Serial-only — emitting through `logger::log()` would round-trip a line
// back through this enqueue path, recursing during a running-stream overflow).
static std::array<char, cfg::LOG_BLE_RING_BUFFER_SIZE> s_ring{};
static std::atomic<size_t> s_head{0};
static std::atomic<size_t> s_tail{0};
static SemaphoreHandle_t s_mutex = nullptr;
static std::atomic<unsigned long> s_droppedLines{0};
static std::atomic<unsigned long> s_lastDropNotice{0};

void init() {
    // Idempotent — allocating the mutex once is the only allocation; head/tail
    // are zeroed on subsequent init() calls too.
    if (s_mutex == nullptr) {
        s_mutex = xSemaphoreCreateMutex();
        if (s_mutex == nullptr) {
            // Allocation failure: emit a Serial-only Bunyan ERROR so it does
            // not route back through the logger.
            Serial.println("{\"level\":50,\"tag\":\"BLE\","
                           "\"msg\":\"BLE log ring mutex alloc failed\"}");
        }
    }
    s_head.store(0);
    s_tail.store(0);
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

void logStreamingEnqueue(const char* data, size_t len) {
    // Fast path: when streaming is off, the common case, bail out without
    // touching the ring mutex. Saves the mutex take on every `logger::log()`
    // when idle.
    if (!s_bleStreaming.load()) return;
    if (data == nullptr || len == 0 || s_mutex == nullptr) return;

    // Best-effort / lossy: never block the producer (which is the BLE / HTTP /
    // loop task) for more than ~10 ms on the mutex. A drop here is preferable
    // to a back-pressure that would jitter the SD capture path or freeze the
    // loop on a stuck consumer.
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(10)) != pdTRUE) return;

    const size_t N = cfg::LOG_BLE_RING_BUFFER_SIZE;
    size_t head = s_head.load();
    size_t tail = s_tail.load();
    size_t available = (head - tail + N) % N;
    size_t free_space = N - available - 1;

    // Drop-oldest eviction: advance the tail one byte at a time until the
    // whole incoming line fits. (Drop one byte at a time keeps the ring simple
    // — it stores raw concatenated json lines, not length-prefixed records.)
    bool dropped = false;
    while (free_space < len && head != tail) {
        tail = (tail + 1) % N;
        free_space++;
        dropped = true;
    }

    if (free_space >= len) {
        for (size_t i = 0; i < len; ++i) {
            s_ring[head] = data[i];
            head = (head + 1) % N;
        }
        s_head.store(head);
    } else {
        // Line is longer than the entire ring buffer — drop it whole. Cannot
        // happen given the 400 B json_line cap in Logger.cpp vs the 4096 B
        // ring, but be defensive about future cap changes. Bytes already
        // evicted via the drop-oldest loop above are not put back: leaving
        // the ring empty here keeps the consumer trivial.
        dropped = true;
    }
    s_tail.store(tail);
    xSemaphoreGive(s_mutex);

    if (dropped) {
        unsigned long total = s_droppedLines.fetch_add(1) + 1;
        // Serial-only — emitting via `LOG_WARNING` would route back through
        // `logger::log()` into this enqueue path during a running-stream
        // overflow (recursion).
        if (total >= s_lastDropNotice.load() + 100UL) {
            s_lastDropNotice.store(total);
            Serial.printf("{\"level\":40,\"tag\":\"BLE\","
                          "\"msg\":\"BLE log ring dropped %lu line(s)\","
                          "\"time\":%lu}\n",
                          total, static_cast<unsigned long>(millis()));
        }
    }
}

unsigned long getDroppedLinesForTest() {
    return s_droppedLines.load();
}

void resetForTest() {
    s_bleStreaming.store(false);
    s_negotiatedMtu.store(0);
    if (s_mutex != nullptr &&
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_head.store(0);
        s_tail.store(0);
        xSemaphoreGive(s_mutex);
    }
    s_droppedLines.store(0);
    s_lastDropNotice.store(0);
}

}  // namespace bleLogStreaming