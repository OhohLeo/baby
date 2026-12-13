#include "Logger.h"

#include <Arduino.h>

#include <array>
#include <cstdarg>
#include <cstdio>

#include "Config.h"
#include "CooperativeWait.h"

// BLE log-streaming sink: Logger stays BLE-agnostic by calling a registered
// function pointer (set via `logger::setBleLogSink`); the BleConnectivity lib
// registers `bleLogStreaming::logStreamingEnqueue` at init. This avoids
// importing `<NimBLEDevice.h>` (and the whole NimBLE-Arduino framework
// headers) into the Logger library compile path, which PlatformIO's library
// dependency finder would not otherwise propagate to Logger.
static void (*s_bleSinkOrNull)(const char*, size_t) = nullptr;
// Optional SD lock hooks (Storage registers storage::lockSd/unlockSd) so
// flush() serialises against Core-1 capture and HTTP without a Storage dep.
static bool (*s_sdLockOrNull)() = nullptr;
static void (*s_sdUnlockOrNull)() = nullptr;

#if LOG_ENABLE_FILE
#include <SD_MMC.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include <cstring>
#endif

namespace logger {

#if LOG_ENABLE_FILE
struct RingBuffer {
    std::array<char, LOG_RING_BUFFER_SIZE> data;
    size_t head;
    size_t tail;
    SemaphoreHandle_t mutex;
};

static RingBuffer s_ring_buffer;
static TaskHandle_t s_flush_task_handle = nullptr;
static volatile bool s_is_flushing = false;
static volatile bool s_sd_ready = false;
static volatile bool s_stop_flush_task = false;
#endif

static volatile bool s_initialized = false;

// cppcheck-suppress unusedFunction
static auto level_to_name(int level) -> const char* {
    switch (level) {
        case static_cast<int>(LogLevel::TRACE):
            return "trace";
        case static_cast<int>(LogLevel::DEBUG):
            return "debug";
        case static_cast<int>(LogLevel::INFO):
            return "info";
        case static_cast<int>(LogLevel::WARN):
            return "warn";
        case static_cast<int>(LogLevel::ERROR):
            return "error";
        case static_cast<int>(LogLevel::FATAL):
            return "fatal";
        default:
            return "info";
    }
}

static void escape_json_string(char* dst, const char* src, size_t dst_size) {
    size_t j = 0;
    for (size_t i = 0; src[i] != '\0' && j < dst_size - 2; ++i) {
        char c = src[i];
        if (c == '"' || c == '\\' || c == '\n' || c == '\r' || c == '\t') {
            if (j + 2 >= dst_size - 1) break;
            dst[j++] = '\\';
            switch (c) {
                case '"':
                    dst[j++] = '"';
                    break;
                case '\\':
                    dst[j++] = '\\';
                    break;
                case '\n':
                    dst[j++] = 'n';
                    break;
                case '\r':
                    dst[j++] = 'r';
                    break;
                case '\t':
                    dst[j++] = 't';
                    break;
            }
        } else {
            dst[j++] = c;
        }
    }
    dst[j] = '\0';
}

// NOLINTNEXTLINE(bugprone-easily-swappable-parameters)
void log(LogLevel level, const char* tag, const char* fmt, ...) {
    if (!s_initialized) return;

    std::array<char, 256> msg_buf{};
    va_list args;
    va_start(args, fmt);
    vsnprintf(msg_buf.data(), msg_buf.size(), fmt, args);
    va_end(args);

    std::array<char, 300> escaped_msg{};
    escape_json_string(escaped_msg.data(), msg_buf.data(), escaped_msg.size());

    std::array<char, 400> json_line{};
    int len = snprintf(json_line.data(), json_line.size(),
                       "{\"name\":\"esp32\",\"hostname\":\"esp32-s3\",\"pid\":1,"
                       "\"level\":%d,\"tag\":\"%s\",\"msg\":\"%s\",\"time\":%lu,\"v\":0}\n",
                       static_cast<int>(level), tag, escaped_msg.data(), millis());

#if LOG_ENABLE_SERIAL
    if (len > 0 && len < static_cast<int>(json_line.size())) {
        Serial.print(json_line.data());
    }
#endif

#if LOG_ENABLE_FILE
    // File logging is best-effort / lossy: if SD isn't ready, a flush is in
    // progress, the mutex can't be taken within 10 ms, or the ring buffer lacks
    // room for the whole line, the entry is silently dropped rather than blocking
    // the caller or partially writing. Serial output above is unaffected.
    if (s_sd_ready && !s_is_flushing && s_ring_buffer.mutex) {
        if (xSemaphoreTake(s_ring_buffer.mutex, pdMS_TO_TICKS(10)) == pdTRUE) {
            size_t available = (s_ring_buffer.head - s_ring_buffer.tail + LOG_RING_BUFFER_SIZE) %
                               LOG_RING_BUFFER_SIZE;
            size_t free_space = LOG_RING_BUFFER_SIZE - available - 1;

            if (free_space >= static_cast<size_t>(len)) {
                for (int i = 0; i < len; ++i) {
                    s_ring_buffer.data[s_ring_buffer.head] = json_line[static_cast<size_t>(i)];
                    s_ring_buffer.head = (s_ring_buffer.head + 1) % LOG_RING_BUFFER_SIZE;
                }
            }
            xSemaphoreGive(s_ring_buffer.mutex);
        }
    }
#endif

    // BLE log-streaming sink (feature.md §2): when the BLE subsystem is
    // streaming log lines, enqueue the same `json_line` payload Serial and SD
    // emit — no log format fork. The registered sink (`bleLogStreaming::
    // logStreamingEnqueue` from BleConnectivity::init()) takes the BLE ring
    // mutex (drop-oldest on overflow) and self-checks `isLogStreaming()`, so
    // the idle cost is a single atomic load; the function pointer is unset
    // when the BLE subsystem never registered a sink (no link). Best-effort /
    // lossy: a guaranteed drop is preferable to blocking the logger task.
    // The ring buffer's drop counter emits a Serial-only WARNING at 100-line
    // boundaries — never a `LOG_WARNING`, to avoid recursing back through
    // this enqueue path.
    if (s_bleSinkOrNull != nullptr && len > 0 && len < static_cast<int>(json_line.size())) {
        s_bleSinkOrNull(json_line.data(), static_cast<size_t>(len));
    }
}

auto write(LogLevel level, const char* tag, const char* message) -> bool {
    log(level, tag, "%s", message);
    return true;
}

#if LOG_ENABLE_FILE
static auto ring_buffer_available() -> size_t {
    return (s_ring_buffer.head - s_ring_buffer.tail + LOG_RING_BUFFER_SIZE) % LOG_RING_BUFFER_SIZE;
}

void flush() {
    if (!s_sd_ready || s_is_flushing) {
        return;
    }

    // Take the SD lock BEFORE raising s_is_flushing: log() drops file entries
    // while the flag is up, so blocking on a Core-1 capture holding the SD bus
    // with the flag already set would silently discard every log line written
    // during the capture. With this ordering the ring keeps filling while we
    // wait for the bus.
    //
    // The hook is bounded (cfg::SD_LOCK_TIMEOUT_MS). On a timeout we return
    // WITHOUT setting s_is_flushing and without touching the ring: the lines
    // stay queued and the next flush tick retries. Writing anyway would race
    // whichever task is holding the bus.
    bool sdLocked = false;
    if (s_sdLockOrNull != nullptr) {
        sdLocked = s_sdLockOrNull();
        if (!sdLocked) {
            Serial.printf(
                "{\"level\":40,\"tag\":\"LOGGER\",\"msg\":\"SD bus busy — "
                "deferring flush\",\"time\":%lu}\n",
                millis());
            return;
        }
    }
    s_is_flushing = true;

    std::array<char, 1024> buffer{};
    size_t bytes_read = 0;

    if (s_ring_buffer.mutex && xSemaphoreTake(s_ring_buffer.mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        size_t available = ring_buffer_available();
        bytes_read = (available < buffer.size() - 1) ? available : buffer.size() - 1;

        // cppcheck-suppress knownConditionTrueFalse
        if (bytes_read > 0) {
            for (size_t i = 0; i < bytes_read; ++i) {
                buffer[i] = s_ring_buffer.data[s_ring_buffer.tail];
                s_ring_buffer.tail = (s_ring_buffer.tail + 1) % LOG_RING_BUFFER_SIZE;
            }
        }
        xSemaphoreGive(s_ring_buffer.mutex);
    }

    if (bytes_read > 0) {
        buffer[bytes_read] = '\0';

        File file = SD_MMC.open(LOG_FILE_PATH, FILE_APPEND);
        if (file) {
            size_t written =
                file.write(reinterpret_cast<const uint8_t*>(buffer.data()), bytes_read);
            file.close();

            if (written != bytes_read) {
                // Use direct Serial output to avoid recursion
                Serial.printf(
                    "{\"level\":50,\"tag\":\"LOGGER\",\"msg\":\"SD write incomplete: %zu/%zu "
                    "bytes\",\"time\":%lu}\n",
                    written, bytes_read, millis());
            }
        } else {
            Serial.printf(
                "{\"level\":50,\"tag\":\"LOGGER\",\"msg\":\"Failed to open %s for "
                "append\",\"time\":%lu}\n",
                LOG_FILE_PATH, millis());
        }
    }

    if (sdLocked && s_sdUnlockOrNull != nullptr) {
        s_sdUnlockOrNull();
    }
    s_is_flushing = false;
}

static void flush_task(void* param) {
    while (!s_stop_flush_task) {
        if (s_sd_ready && s_ring_buffer.mutex) {
            bool threshold_reached = false;

            if (xSemaphoreTake(s_ring_buffer.mutex, pdMS_TO_TICKS(10)) == pdTRUE) {
                size_t available = ring_buffer_available();
                size_t threshold = (LOG_RING_BUFFER_SIZE * LOG_FLUSH_THRESHOLD_PERCENT) / 100;
                threshold_reached = (available >= threshold);
                xSemaphoreGive(s_ring_buffer.mutex);
            }

            if (threshold_reached) {
                flush();
            }
        }

        // Sleep until the next flush interval, but wake in short slices so a
        // shutdown() request is honoured promptly (keeps pre-sleep latency low).
        for (int elapsed = 0; elapsed < LOG_FLUSH_INTERVAL_MS && !s_stop_flush_task;
             elapsed += 50) {
            vTaskDelay(pdMS_TO_TICKS(50));
        }
    }

    // Stop requested: exit cleanly so shutdown() can drain the ring buffer
    // without racing this task on the SD/SPI bus.
    s_flush_task_handle = nullptr;
    vTaskDelete(nullptr);
}
#endif

// cppcheck-suppress unusedFunction
void init() {
    if (s_initialized) {
        return;
    }

    // s_bleSinkOrNull is already initialized at static construction (nullptr);
    // the BLE subsystem registers a sink via setBleLogSink() during its init().

#if LOG_ENABLE_FILE
    s_ring_buffer.head = 0;
    s_ring_buffer.tail = 0;
    s_ring_buffer.mutex = xSemaphoreCreateMutex();

    if (!s_ring_buffer.mutex) {
        Serial.println("{\"level\":60,\"tag\":\"LOGGER\",\"msg\":\"Failed to create mutex\"}");
        return;
    }

    s_sd_ready = false;

    xTaskCreatePinnedToCore(flush_task, "log_flush", 4096, nullptr, 1, &s_flush_task_handle, 0);

    if (!s_flush_task_handle) {
        Serial.println("{\"level\":60,\"tag\":\"LOGGER\",\"msg\":\"Failed to create flush task\"}");
    }
#endif

    s_initialized = true;
}

// cppcheck-suppress unusedFunction
void start() {
#if LOG_ENABLE_FILE
    s_sd_ready = true;
#endif
}

// cppcheck-suppress unusedFunction
void shutdown() {
#if LOG_ENABLE_FILE
    // Ask the background flush task to stop and wait for it to exit. After this
    // loop we are the only context touching the SD/SPI bus (H3), so the
    // synchronous drain below cannot race an async write.
    // Bounded: the flush task can be parked on the SD lock behind a wedged
    // Core-1 write, and an unbounded spin here would keep the device awake
    // (and out of deep sleep) forever instead of just losing the tail of the
    // log. cfg::SD_LOCK_TIMEOUT_MS is that task's own worst case; allow one
    // full window plus a tick of slack.
    if (s_flush_task_handle != nullptr) {
        s_stop_flush_task = true;
        const uint32_t deadline = millis() + cfg::SD_LOCK_TIMEOUT_MS + 100;
        while (s_flush_task_handle != nullptr && static_cast<int32_t>(millis() - deadline) < 0) {
            cooperativeWait::wait(5, millis, delay);
        }
        if (s_flush_task_handle != nullptr) {
            Serial.printf(
                "{\"level\":40,\"tag\":\"LOGGER\",\"msg\":\"flush task did not "
                "exit in time — skipping final drain\",\"time\":%lu}\n",
                millis());
            return;
        }
    }

    // Drain whatever remains in the ring buffer to SD. flush() moves at most
    // ~1 KB per call, so loop until empty (bounded to avoid spinning if a
    // write keeps failing).
    if (s_sd_ready && s_ring_buffer.mutex) {
        size_t guard = 0;
        size_t maxIters = (LOG_RING_BUFFER_SIZE / 1024) + 2;
        while (ring_buffer_available() > 0 && guard++ < maxIters) {
            flush();
        }
    }
#endif
}

void setBleLogSink(BleLogSinkFn sink) {
    // Atomic store on a word-aligned function pointer (32-bit aligned slot
    // on ESP32). The `log()` hot path reads `s_bleSinkOrNull` non-blockingly
    // and calls the latest registered sink. Passing nullptr unregisters a
    // sink — `log()` then skips the BLE branch.
    s_bleSinkOrNull = sink;
}

void setSdLockHooks(SdLockFn lockFn, SdUnlockFn unlockFn) {
    s_sdLockOrNull = lockFn;
    s_sdUnlockOrNull = unlockFn;
}

}  // namespace logger
