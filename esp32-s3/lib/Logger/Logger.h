#pragma once

#include <cstddef>  // size_t (BleLogSinkFn signature)
#include <cstdint>

// Module tags
#define TAG_SYS "SYS"
#define TAG_STRG "STRG"
#define TAG_CAM "CAM"
#define TAG_BTN "BTN"
#define TAG_BLE "BLE"
#define TAG_WIFI "WIFI"
#define TAG_HTTP "HTTP"
#define TAG_MDNS "MDNS"
#define TAG_RGB "RGB"
#define TAG_USB "USB"

// Bunyan log levels
enum class LogLevel : int { TRACE = 10, DEBUG = 20, INFO = 30, WARN = 40, ERROR = 50, FATAL = 60 };

// Ring buffer configuration (configurable via build flags)
#ifndef LOG_RING_BUFFER_SIZE
#define LOG_RING_BUFFER_SIZE 4096
#endif

#ifndef LOG_FLUSH_INTERVAL_MS
#define LOG_FLUSH_INTERVAL_MS 1000
#endif

#ifndef LOG_FLUSH_THRESHOLD_PERCENT
#define LOG_FLUSH_THRESHOLD_PERCENT 75
#endif

// File logging path
#ifndef LOG_FILE_PATH
#define LOG_FILE_PATH "/system.log"
#endif

// ============================================================================
// Logger Interface
// ============================================================================

namespace logger {
void init();
void start();
void log(LogLevel level, const char* tag, const char* fmt, ...);
bool write(LogLevel level, const char* tag, const char* message);
void flush();
// Stops the background flush task and synchronously drains the ring buffer
// to SD. Call before deep sleep / power-down so buffered file logs are not
// lost and no async SD write races the shutdown path.
void shutdown();

// BLE log-streaming sink registration. Logger stays BLE-agnostic: a BLE
// subsystem (`bleLogStreaming::logStreamingEnqueue`) registers its
// enqueue callback here at init time. Passing `nullptr` unregisters the
// sink (e.g. on disconnect). See feature.md §2 for the on-wire framing
// (one JSON newline-terminated log line per BLE notification) and see
// Logger.cpp §sink for how the third fan-out branch calls this callback
// with the same `json_line` payload Serial/SD emit.
using BleLogSinkFn = void (*)(const char* data, size_t len);
void setBleLogSink(BleLogSinkFn sink);

// Optional SD bus lock for flush(). Storage registers lock/unlock hooks so
// Logger stays Storage-agnostic while serialising SD_MMC access against
// Core-1 capture and HTTP handlers. The lock hook is BOUNDED and reports
// whether it acquired: on false, flush() leaves the ring untouched and
// retries on the next tick rather than writing to a card another task is
// mid-op on (and rather than blocking Core 0 forever).
using SdLockFn = bool (*)();
using SdUnlockFn = void (*)();
void setSdLockHooks(SdLockFn lockFn, SdUnlockFn unlockFn);
}  // namespace logger

// ============================================================================
// Logging Macros (Zero-Cost When Disabled)
// ============================================================================

#if LOG_ENABLE_SERIAL || LOG_ENABLE_FILE
#define LOG_ERROR(tag, fmt, ...) logger::log(LogLevel::ERROR, tag, fmt, ##__VA_ARGS__)
#define LOG_WARNING(tag, fmt, ...) logger::log(LogLevel::WARN, tag, fmt, ##__VA_ARGS__)
#define LOG_INFO(tag, fmt, ...) logger::log(LogLevel::INFO, tag, fmt, ##__VA_ARGS__)
#define LOG_DEBUG(tag, fmt, ...) logger::log(LogLevel::DEBUG, tag, fmt, ##__VA_ARGS__)
#else
#define LOG_ERROR(tag, fmt, ...) ((void)0)
#define LOG_WARNING(tag, fmt, ...) ((void)0)
#define LOG_INFO(tag, fmt, ...) ((void)0)
#define LOG_DEBUG(tag, fmt, ...) ((void)0)
#endif
