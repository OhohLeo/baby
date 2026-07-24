#include "BleLogStreaming.h"

#include "Config.h"
#include "Logger.h"

#include <Arduino.h>  // Serial.printf for Serial-only drop warning
#include <BLECharacteristic.h>
#include <array>
#include <atomic>
#include <cstring>
#include <string>

#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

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

// --- Stream task side: char pointer + CCCD subscription flag ----------------
// Cached at init() once `BleConnectivity::init()` has created the Log Stream
// characteristic. The stream task reads it once per iteration. The atomic
// `s_centralSubscribed` flips on/off from the `BLE2902` CCCD descriptor's
// `onWrite` (Log Stream subscriptions are write events on CCCD).
static BLECharacteristic* s_pLogStreamChar = nullptr;
static std::atomic<bool> s_centralSubscribed{false};
static TaskHandle_t s_streamTaskHandle = nullptr;

void onStreamCccdEnabled(bool enabled) {
    s_centralSubscribed.store(enabled);
}

bool isCentralSubscribed() {
    return s_centralSubscribed.load();
}

void onDisconnect() {
    // Ordered teardown (§3.b "Disconnect semantics"):
    //   1. Stop the producer (logger::log) from enqueuing into the BLE ring —
    //      `isLogStreaming()` self-checks on every enqueue.
    //   2. Clear the central-subscribed flag so the `log_ble_stream` task
    //      stops calling notify() on the (now-stale) characteristic.
    //   3. Reset cached MTU — a fresh central re-negotiates on connect /
    //      MTU-change, so leaving a stale value would risk fooling the START
    //      guard. Reset to 0 leaves the START guard conservative (refuses
    //      below 256).
    //   4. Drop the BLE log ring buffer's head/tail to zero (any partially
    //      queued lines are discarded).
    //
    // NOTE: do NOT delete the `log_ble_stream` task or free the mutex here —
    // the device's BLE GATT session lives for the device's lifetime; the next
    // `onConnect` will resume enqueuing.
    s_bleStreaming.store(false);
    s_centralSubscribed.store(false);
    s_negotiatedMtu.store(0);
    if (s_mutex != nullptr &&
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_head.store(0);
        s_tail.store(0);
        xSemaphoreGive(s_mutex);
    }
}

// Unlocked ring-level query — caller holds `s_mutex`.
static size_t ringAvailableUnlocked() {
    const size_t head = s_head.load();
    const size_t tail = s_tail.load();
    return (head - tail + cfg::LOG_BLE_RING_BUFFER_SIZE) %
           cfg::LOG_BLE_RING_BUFFER_SIZE;
}

// Dequeue exactly one newline-terminated log line from the ring, applying
// the contract-pinned fragment cap (`min(MTU,512)-3`) and the truncate+`\n`
// rule (lossy, never corrupt). Caller-allocated `outBuf` must hold at least
// `cap` bytes. Sets `*outWritten` to the emitted byte count, including the
// trailing `\n`. Returns false (with `*outWritten = 0`) when the ring is
// empty. NOTE: holds `s_mutex` while scanning; the scan length is bounded by
// the 400 B json_line cap so this is fast.
static bool s_drainOneLine(char* outBuf, size_t outSize, size_t* outWritten) {
    if (outWritten != nullptr) *outWritten = 0;
    if (outBuf == nullptr || outSize == 0 || s_mutex == nullptr) return false;

    // cap = min(negotiated MTU, BLE_LOG_APP_BUFFER_MAX) - 3
    const uint16_t negotiated = s_negotiatedMtu.load();
    const size_t appMax = static_cast<size_t>(cfg::BLE_LOG_APP_BUFFER_MAX);
    const size_t rawCap = (static_cast<size_t>(negotiated) < appMax)
                              ? static_cast<size_t>(negotiated)
                              : appMax;
    const size_t cap = (rawCap > 3) ? rawCap - 3 : 0;
    if (cap == 0 || cap > outSize) return false;

    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(10)) != pdTRUE) return false;

    const size_t N = cfg::LOG_BLE_RING_BUFFER_SIZE;
    size_t head = s_head.load();
    size_t tail = s_tail.load();

    if (head == tail) {
        // Empty ring — nothing to emit.
        xSemaphoreGive(s_mutex);
        return false;
    }

    size_t n = 0;
    bool gotNewline = false;
    bool truncated = false;
    while (head != tail) {
        char c = s_ring[tail];
        tail = (tail + 1) % N;
        if (c == '\n') {
            gotNewline = true;
            break;
        }
        if (n + 1 < cap) {  // keep coal at least one byte for trailing '\n'
            outBuf[n++] = c;
        } else {
            // Lines longer than cap-1 are discarded past the cap to keep the
            // next notify's frame intact (lossy, never corrupt).
            truncated = true;
        }
    }
    s_tail.store(tail);
    xSemaphoreGive(s_mutex);

    (void)truncated;  // tracked for clarity; observability is via Serial here
    (void)gotNewline;
    // Contract: every notify payload ends with `\n`, regardless of source.
    outBuf[n++] = '\n';

    if (outWritten != nullptr) *outWritten = n;
    return true;
}

// `log_ble_stream` FreeRTOS task (4096 B stack, core 0, priority 1).
// Drains the BLE log ring buffer and emits one notify per dequeued line.
// Gated on `s_bleStreaming && s_centralSubscribed && s_pLogStreamChar != nullptr`
// so it idles silently when the central unsubscribed or streaming was STOPped.
// ~5 ms self-pacing sweep; longer slice when the ring is > 75% full to let the
// stack drain.
static void streamTask(void* /*arg*/) {
    std::array<char, cfg::BLE_LOG_APP_BUFFER_MAX> lineBuf{};
    while (true) {
        size_t written = 0;
        bool didNotify = false;
        if (s_bleStreaming.load() && s_centralSubscribed.load() &&
            s_pLogStreamChar != nullptr) {
            if (s_drainOneLine(lineBuf.data(), lineBuf.size(), &written)) {
                s_pLogStreamChar->setValue(
                    std::string(lineBuf.data(), written));
                s_pLogStreamChar->notify();
                didNotify = true;
            }
        }

        const size_t threshold = (cfg::LOG_BLE_RING_BUFFER_SIZE * 3) / 4;
        size_t level = 0;
        if (s_mutex != nullptr &&
            xSemaphoreTake(s_mutex, pdMS_TO_TICKS(5)) == pdTRUE) {
            level = ringAvailableUnlocked();
            xSemaphoreGive(s_mutex);
        }
        if (!didNotify || level > threshold) {
            vTaskDelay(pdMS_TO_TICKS(5));
        } else {
            vTaskDelay(pdMS_TO_TICKS(1));
        }
    }
    // Never returns; task is deleted only on device shutdown via the
    // BLE teardown path (NOT done from this task itself).
}

void init(BLECharacteristic* pLogStreamChar) {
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
    s_pLogStreamChar = pLogStreamChar;
    if (s_streamTaskHandle == nullptr) {
        if (xTaskCreatePinnedToCore(streamTask, "log_ble_stream", 4096,
                                    nullptr, 1, &s_streamTaskHandle,
                                    0) != pdPASS) {
            s_streamTaskHandle = nullptr;
            Serial.println("{\"level\":50,\"tag\":\"BLE\","
                           "\"msg\":\"log_ble_stream task alloc failed\"}");
        }
    }
}

bool drainOneLogLineForTest(char* outBuf, size_t outSize, size_t* outWritten) {
    return s_drainOneLine(outBuf, outSize, outWritten);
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
    // Lazily allocate the ring mutex so Unity host tests — which never call
    // `bleLogStreaming::init(BLECharacteristic*)` (the device's firmware entry
    // would, but tests run their own `setup()`) — can still exercise enqueue /
    // drain paths without also spawning the `log_ble_stream` task. Idempotent:
    // main firmware init() has already created the mutex; this becomes a
    // no-op for the alloc step.
    if (s_mutex == nullptr) {
        s_mutex = xSemaphoreCreateMutex();
    }
    s_bleStreaming.store(false);
    s_negotiatedMtu.store(0);
    s_centralSubscribed.store(false);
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