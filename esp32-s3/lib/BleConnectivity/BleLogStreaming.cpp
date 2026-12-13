#include "BleLogStreaming.h"

#include <Arduino.h>  // Serial.printf for the recursion-safe Serial-only sink
#include <NimBLEDevice.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include <array>
#include <atomic>
#include <cstdarg>
#include <cstdio>
#include <cstring>

#include "BleConnectivity.h"  // notifyStatus for the out-of-band START refusal
#include "Config.h"
#include "CooperativeWait.h"
#include "Logger.h"

namespace bleLogStreaming {

// Streaming-active flag. A single atomic makes START/STOP re-entrancy-safe
// per the pinned idempotency semantics (feature.md §2 Behaviour): a duplicate
// START writes the same flag true (no log-cursor reset — the BLE ring buffer
// is drop-oldest and has no cursor to reset) and the stream task reads the
// flag non-blockingly.
static std::atomic<bool> s_bleStreaming{false};

// Negotiated MTU cached on `ServerCallbacks::onConnect` /
// `ServerCallbacks::onMTUChange` (NimBLE's
// `NimBLEServer::getPeerMTU(connHandle)` + `onMTUChange(mtu, connInfo)`
// respectively). The Log Control START handler refuses streaming if this is <
// BLE_MTU_MIN_STREAMING (256); the `log_ble_stream` task uses it to compute the
// per-notify fragment cap `min(mtu, 512) - 3`.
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

// --- Output side: the pluggable line emitter --------------------------------
// See the header. One ring, one destructive drain, one emitter — the
// exclusivity invariant guarantees at most one log consumer is ever live, so
// installing a second emitter replaces the first rather than fanning out.
// `s_emitterCap` of 0 means "derive the fragment cap from the negotiated MTU",
// which is the BLE behaviour; a Wi-Fi emitter passes a fixed cap instead.
static std::atomic<LineEmitter> s_emitter{nullptr};
static std::atomic<size_t> s_emitterCap{0};

// Defined below, forward-declared for the teardown paths that precede them.
static bool bleLineEmitter(char* line, size_t len);
static bool detachEmitterIfCurrent(LineEmitter emitter);

// --- Stream task side: char pointer + CCCD subscription flag ----------------
// Cached at init() once `BleConnectivity::init()` has created the Log Stream
// characteristic. The stream task reads it once per iteration. The atomic
// `s_centralSubscribed` flips on/off from the
// `NimBLECharacteristicCallbacks::onSubscribe` callback (Log Stream
// subscriptions are write events on the auto-created 0x2902 CCCD).
// `s_pLogStreamChar` is atomic because `clearStreamCharacteristic()` (loop(),
// Core 0, inside BLE teardown) races the stream task's own read of it, and the
// object it points at is destroyed by `NimBLEDevice::deinit(true)` right after.
// `s_streamBusy` is the handshake that makes clearing it SAFE rather than
// merely racy-in-a-smaller-window: the task raises it BEFORE loading the
// pointer, so a clearer that observes it low is guaranteed the task will load
// the already-nulled pointer on its next pass.
static std::atomic<NimBLECharacteristic*> s_pLogStreamChar{nullptr};
static std::atomic<bool> s_streamBusy{false};
static std::atomic<bool> s_centralSubscribed{false};
static TaskHandle_t s_streamTaskHandle = nullptr;

// Emit one Bunyan record straight to Serial, bypassing `logger::log()`. The BLE
// sink is registered with the logger, so logging from the enqueue path (or from
// the init-time allocation failures, which run before the sink is live) would
// recurse back into this file. Mirrors Logger.cpp's `json_line` field set
// exactly so the output still parses as the same record type downstream.
static void serialOnlyLog(LogLevel level, const char* fmt, ...) {
    std::array<char, 160> msg{};
    va_list args;
    va_start(args, fmt);
    vsnprintf(msg.data(), msg.size(), fmt, args);
    va_end(args);
    Serial.printf(
        "{\"name\":\"esp32\",\"hostname\":\"esp32-s3\",\"pid\":1,"
        "\"level\":%d,\"tag\":\"%s\",\"msg\":\"%s\",\"time\":%lu,"
        "\"v\":0}\n",
        static_cast<int>(level), TAG_BLE, msg.data(), static_cast<unsigned long>(millis()));
}

// Fold `n` lost lines into the drop counter, emitting one Serial-only WARNING
// each time the running total crosses a 100-line boundary. Serial-only:
// `LOG_WARNING` would route back through `logger::log()` into the ring — from
// the enqueue path that is direct recursion, and from the stream task it would
// enqueue a new line for every dropped one while the ring is already saturated.
static void s_recordDroppedLines(unsigned long n) {
    if (n == 0) {
        return;
    }
    const unsigned long total = s_droppedLines.fetch_add(n) + n;
    if (total >= s_lastDropNotice.load() + 100UL) {
        s_lastDropNotice.store(total);
        serialOnlyLog(LogLevel::WARN, "BLE log ring dropped %lu line(s)", total);
    }
}

void onStreamCccdEnabled(bool enabled) { s_centralSubscribed.store(enabled); }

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
    // Guarded on BLE actually owning the output. A central that connects and
    // drops again WITHOUT subscribing during the SWITCH:ble window fires this
    // callback while the Wi-Fi transport is still up — and clearing the shared
    // streaming flag there would silently stop a live SSE log feed that has
    // nothing to do with this link.
    if (s_emitter.load() == &bleLineEmitter) {
        s_bleStreaming.store(false);
    }
    s_centralSubscribed.store(false);
    s_negotiatedMtu.store(0);
    if (s_mutex != nullptr && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_head.store(0);
        s_tail.store(0);
        xSemaphoreGive(s_mutex);
    }
}

void clearStreamCharacteristic() {
    // Called from the BLE teardown path (transport switch / pre-deep-sleep)
    // immediately before `NimBLEDevice::deinit(true)` frees the Log Stream
    // characteristic.
    //
    // onDisconnect() alone is NOT enough: it clears the gating flags, but the
    // stream task re-checks nothing once it is inside the batch loop, so a
    // task preempted mid-batch resumes into setValue()/notify() on freed
    // memory (heap corruption / LoadProhibited). Null the pointer first, then
    // wait for any in-progress batch to finish.
    onDisconnect();
    s_pLogStreamChar.store(nullptr);

    // COMPARE-AND-CLEAR, and only quiesce if this teardown actually owned the
    // output. The SWITCH:ble TIMEOUT path (src/Transport.cpp) runs this teardown
    // while Wi-Fi is still up and possibly still feeding a live SSE log stream:
    // an unconditional detach there would kill that stream silently, on a link
    // nothing touched.
    if (!detachEmitterIfCurrent(&bleLineEmitter)) {
        return;
    }

    const uint32_t deadline = millis() + cfg::BLE_TEARDOWN_QUIESCE_MS;
    while (s_streamBusy.load() && static_cast<int32_t>(millis() - deadline) < 0) {
        cooperativeWait::wait(1, millis, delay);
    }
    if (s_streamBusy.load()) {
        serialOnlyLog(LogLevel::WARN, "log_stream still in an emit batch at teardown");
    }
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

    // cap = min(<emitter budget>, BLE_LOG_APP_BUFFER_MAX) - 3
    //
    // The emitter budget is the negotiated MTU on BLE (the -3 is the ATT
    // header, pinned by contracts/ble/gatt-profile.yaml) and a fixed cap on any
    // other transport. Reading it from the emitter rather than always from the
    // MTU is the ONLY change this seam makes to the drain: the truncate-and-
    // still-newline-terminate rule below is untouched, so "lossy, never
    // corrupt" still holds byte for byte.
    const size_t attachedCap = s_emitterCap.load();
    const size_t budget =
        (attachedCap > 0) ? attachedCap : static_cast<size_t>(s_negotiatedMtu.load());
    const size_t appMax = static_cast<size_t>(cfg::BLE_LOG_APP_BUFFER_MAX);
    const size_t rawCap = (budget < appMax) ? budget : appMax;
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

// The BLE output side, as an emitter. Every BLE-specific gate that used to live
// in the stream task's loop condition lives here instead: the task no longer
// knows what a CCCD or a characteristic is, which is what lets the same ring and
// the same drain feed the SSE `log_stream` event over Wi-Fi.
//
// Returns false rather than notifying when the link is not ready, and the drain
// treats that exactly as it treated a failed notify() — as a drop.
static bool bleLineEmitter(char* line, size_t len) {
    if (!s_centralSubscribed.load()) {
        return false;
    }
    NimBLECharacteristic* streamChar = s_pLogStreamChar.load();
    if (streamChar == nullptr) {
        return false;
    }
    // Raw-buffer overload — avoids a per-notify std::string heap allocation on
    // what is otherwise an allocation-free path.
    streamChar->setValue(reinterpret_cast<uint8_t*>(line), len);
    return streamChar->notify();
}

// `log_ble_stream` FreeRTOS task (4096 B stack, core 0, priority 1).
// Drains the BLE log ring buffer and emits one notify per dequeued line.
// Gated on `s_bleStreaming && s_centralSubscribed && s_pLogStreamChar != nullptr`
// so it idles silently when the central unsubscribed or streaming was STOPped —
// an idle sweep touches no locks at all, since the ring mutex is on the
// producer's (`logger::log()`) hot path.
static void streamTask(void* /*arg*/) {
    std::array<char, cfg::BLE_LOG_APP_BUFFER_MAX> lineBuf{};
    while (true) {
        if (!s_bleStreaming.load() || s_emitter.load() == nullptr) {
            vTaskDelay(pdMS_TO_TICKS(cfg::BLE_LOG_STREAM_IDLE_DELAY_MS));
            continue;
        }

        // Raise the busy handshake BEFORE loading the emitter. The ordering is
        // what makes detachEmitter() safe: a detacher that stores nullptr and
        // then sees s_streamBusy low knows this task has not yet captured the
        // pointer and will load the null on its next pass. Unchanged from the
        // BLE-only version except for what is being protected — previously the
        // characteristic pointer, now the emitter that dereferences it.
        s_streamBusy.store(true);
        const LineEmitter emitter = s_emitter.load();
        if (emitter == nullptr) {
            s_streamBusy.store(false);
            vTaskDelay(pdMS_TO_TICKS(cfg::BLE_LOG_STREAM_IDLE_DELAY_MS));
            continue;
        }

        // Drain a bounded batch per wakeup: one line per tick would cap the
        // consumer near 1000 lines/s and let a burst overflow the ring into
        // drop-oldest eviction. The batch cap keeps the task from starving
        // other core-0 work when the producer is saturating the ring.
        size_t notified = 0;
        while (notified < cfg::BLE_LOG_STREAM_BATCH_MAX) {
            size_t written = 0;
            if (!s_drainOneLine(lineBuf.data(), lineBuf.size(), &written)) {
                break;
            }
            if (!emitter(lineBuf.data(), written)) {
                // The transport could not take the line (BLE: out of mbufs;
                // SSE: no listener or a full per-client queue). The line is
                // already off the ring and cannot be put back, so count it as a
                // drop — otherwise the app sees a gap with no drop indication at
                // all — and stop draining so the batch does not shred the rest
                // of the ring against a wedged output. The tick of backoff below
                // lets the transport recover.
                s_recordDroppedLines(1);
                break;
            }
            ++notified;
        }
        // Release the handshake before sleeping — the pointer is no longer
        // held past this point.
        s_streamBusy.store(false);

        // Ran dry this sweep → back off; still draining → yield one tick and
        // come straight back for the next batch.
        vTaskDelay(pdMS_TO_TICKS(notified == 0 ? cfg::BLE_LOG_STREAM_IDLE_DELAY_MS : 1));
    }
    // Never returns; task is deleted only on device shutdown via the
    // BLE teardown path (NOT done from this task itself).
}

void init(NimBLECharacteristic* pLogStreamChar) {
    // Idempotent — allocating the mutex once is the only allocation; head/tail
    // are zeroed on subsequent init() calls too.
    if (s_mutex == nullptr) {
        s_mutex = xSemaphoreCreateMutex();
        if (s_mutex == nullptr) {
            // Allocation failure: emit a Serial-only Bunyan ERROR so it does
            // not route back through the logger.
            serialOnlyLog(LogLevel::ERROR, "BLE log ring mutex alloc failed");
        }
    }
    s_head.store(0);
    s_tail.store(0);
    s_pLogStreamChar.store(pLogStreamChar);
    // NOT attachEmitter() here. init() runs at the START of the SWITCH:ble
    // coexistence window, while Wi-Fi is still serving and an SSE listener may
    // own the ring; claiming it here stole a live feed, and a switch that then
    // timed out left that listener attached to nothing. BLE claims the ring on
    // the START opcode instead — see onLogControlWrite.
    if (s_streamTaskHandle == nullptr) {
        if (xTaskCreatePinnedToCore(streamTask, "log_ble_stream", 4096, nullptr, 1,
                                    &s_streamTaskHandle, 0) != pdPASS) {
            s_streamTaskHandle = nullptr;
            serialOnlyLog(LogLevel::ERROR, "log_ble_stream task alloc failed");
        }
    }
}

bool drainOneLogLineForTest(char* outBuf, size_t outSize, size_t* outWritten) {
    return s_drainOneLine(outBuf, outSize, outWritten);
}

void onNegotiatedMtu(uint16_t mtu) { s_negotiatedMtu.store(mtu); }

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
                LOG_WARNING(TAG_BLE, "Start refused: MTU %u < %u", static_cast<unsigned int>(mtu),
                            static_cast<unsigned int>(cfg::BLE_MTU_MIN_STREAMING));
                // Log Control is write-without-response-class and cannot NACK,
                // so a silent refusal leaves the app showing "Streaming" with
                // an empty view forever — which is exactly what a central that
                // cannot raise its MTU (iOS caps ATT MTU at 185) always gets.
                // Report it out-of-band on Status, alongside CONNECTED:/
                // WIFI_FAILED/WIFI_READY:.
                bleConnectivity::notifyStatus(String(cfg::BLE_PAYLOAD_LOG_REFUSED_MTU) + ":" +
                                              String(mtu));
                break;
            }
            // Claim the shared ring for BLE. Cap source 0 = derive the fragment
            // cap from the negotiated MTU, which is the contract this transport
            // has always had. Safe to take unconditionally here: a START can only
            // arrive on an established BLE link, which by the exclusivity
            // invariant means no Wi-Fi transport is serving.
            attachEmitter(&bleLineEmitter, 0);
            s_bleStreaming.store(true);
            break;
        }

        case cfg::BLE_LOG_OPCODE_STOP:
            if (!s_bleStreaming.load()) {
                // Idempotent no-op while idle.
                LOG_INFO(TAG_BLE, "Stop ignored: not streaming");
            } else {
                s_bleStreaming.store(false);
                detachEmitterIfCurrent(&bleLineEmitter);
            }
            break;

        default:
            // WRITE-class characteristic cannot NACK (write-without-response-class
            // per feature.md §2 / gatt-profile.yaml). WARNING + ignore.
            LOG_WARNING(TAG_BLE, "Unknown log opcode 0x%02X", static_cast<unsigned int>(opcode));
            break;
    }
}

bool isLogStreaming() { return s_bleStreaming.load(); }

void setNegotiatedMtuForTest(uint16_t mtu) { s_negotiatedMtu.store(mtu); }

uint16_t getNegotiatedMtu() { return s_negotiatedMtu.load(); }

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

    // Drop-oldest eviction, LINE-ALIGNED: advance the tail past whole
    // '\n'-terminated lines until the incoming line fits. Evicting raw bytes
    // would leave a headless fragment at the tail, which the drain step would
    // then emit as a complete, '\n'-terminated notify — the contract is lossy,
    // never corrupt (gatt-profile.yaml Log Stream), so a partial line must
    // never survive eviction.
    unsigned long droppedLines = 0;
    while (free_space < len && head != tail) {
        bool foundNewline = false;
        while (tail != head) {
            const char c = s_ring[tail];
            tail = (tail + 1) % N;
            free_space++;
            if (c == '\n') {
                foundNewline = true;
                break;
            }
        }
        droppedLines++;
        if (!foundNewline) {
            // No terminator left in the ring (cannot happen for logger
            // json_line payloads, which always end in '\n'): the ring is now
            // empty and the loop exits on head == tail.
            break;
        }
    }

    if (free_space >= len) {
        // Copy in at most two memcpy segments around the wrap point rather than
        // byte-at-a-time with a modulo each, since this runs under the mutex on
        // the producer's (`logger::log()`) path.
        const size_t firstChunk = (len < N - head) ? len : (N - head);
        std::memcpy(&s_ring[head], data, firstChunk);
        if (firstChunk < len) {
            std::memcpy(&s_ring[0], data + firstChunk, len - firstChunk);
        }
        head = (head + len) % N;
        s_head.store(head);
    } else {
        // Line is longer than the entire ring buffer — drop it whole. Cannot
        // happen given the 400 B json_line cap in Logger.cpp vs the 4096 B
        // ring, but be defensive about future cap changes. Bytes already
        // evicted via the drop-oldest loop above are not put back: leaving
        // the ring empty here keeps the consumer trivial.
        droppedLines++;
    }
    s_tail.store(tail);
    xSemaphoreGive(s_mutex);

    s_recordDroppedLines(droppedLines);
}

unsigned long getDroppedLinesForTest() { return s_droppedLines.load(); }

void resetForTest() {
    // Lazily allocate the ring mutex so Unity host tests — which never call
    // `bleLogStreaming::init(NimBLECharacteristic*)` (the device's firmware entry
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
    if (s_mutex != nullptr && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_head.store(0);
        s_tail.store(0);
        xSemaphoreGive(s_mutex);
    }
    s_droppedLines.store(0);
    s_lastDropNotice.store(0);
}

// --- Emitter seam ----------------------------------------------------------

// Detach only if `emitter` is the installed one. Returns whether it was.
static bool detachEmitterIfCurrent(LineEmitter emitter) {
    LineEmitter expected = emitter;
    if (!s_emitter.compare_exchange_strong(expected, nullptr)) {
        return false;
    }
    s_emitterCap.store(0);
    return true;
}

void attachEmitter(LineEmitter emitter, size_t maxLineBytes) {
    s_emitterCap.store(maxLineBytes);
    s_emitter.store(emitter);
}

void detachEmitter(LineEmitter emitter) {
    if (!detachEmitterIfCurrent(emitter)) {
        return;
    }
    // Same quiesce contract as clearStreamCharacteristic: the caller is about
    // to free whatever the emitter closes over, so wait for a batch in flight.
    const uint32_t deadline = millis() + cfg::BLE_TEARDOWN_QUIESCE_MS;
    while (s_streamBusy.load() && static_cast<int32_t>(millis() - deadline) < 0) {
        cooperativeWait::wait(1, millis, delay);
    }
}

void setStreamingEnabled(bool enabled) { s_bleStreaming.store(enabled); }

}  // namespace bleLogStreaming
