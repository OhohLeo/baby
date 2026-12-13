#include "Storage.h"

#include <Arduino.h>
#include <SD_MMC.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

#include <array>
#include <atomic>
#include <cstring>

#include "Config.h"
#include "Logger.h"

namespace {
bool s_mounted = false;
// Free-space cache. Written only from loop() (refreshSdFreeBytes); read from
// the HTTP handlers on the AsyncTCP task and from the SSE snapshot, hence
// atomic rather than plain. See Storage.h for why the figure is sampled at all.
std::atomic<uint64_t> s_freeBytes{0};
uint32_t s_freeBytesSampledAtMs = 0;
bool s_freeBytesSampled = false;
constexpr uint32_t kFreeBytesSampleIntervalMs = 30000;
// Written from loopTask (usbMsc::update) and read from the Core-1 capture task
// and the logger flush task, so it must not be cached in a register.
volatile bool s_suspended = false;
SemaphoreHandle_t s_sdMutex = nullptr;
}  // namespace

// Must run from setup() before the Core-1 capture task starts: creating the
// mutex lazily from two cores would race. Recursive because the capture path
// takes the lock and then re-enters via ensureMounted/saveFile.
void storage::initSdLock() {
    if (s_sdMutex != nullptr) {
        return;
    }
    s_sdMutex = xSemaphoreCreateRecursiveMutex();
    if (s_sdMutex == nullptr) {
        Serial.println("{\"level\":60,\"tag\":\"STRG\",\"msg\":\"SD mutex alloc failed\"}");
    }
}

auto storage::lockSd() -> bool {
    if (s_sdMutex == nullptr) {
        // No mutex (alloc failed, or initSdLock() not reached yet on the
        // single-threaded setup path) — there is nothing to contend with.
        return true;
    }
    if (xSemaphoreTakeRecursive(s_sdMutex, pdMS_TO_TICKS(cfg::SD_LOCK_TIMEOUT_MS)) == pdTRUE) {
        return true;
    }
    // Never wait unbounded: one wedged SD op (card pulled mid-write, bad card)
    // would otherwise deadlock every other consumer — HTTP handlers, the
    // logger flush and the Core-1 capture task — permanently.
    LOG_ERROR(TAG_STRG, "SD bus lock timed out after %lu ms (core=%d)",
              static_cast<unsigned long>(cfg::SD_LOCK_TIMEOUT_MS),
              static_cast<int>(xPortGetCoreID()));
    return false;
}

void storage::unlockSd() {
    if (s_sdMutex != nullptr) {
        xSemaphoreGiveRecursive(s_sdMutex);
    }
}

namespace {

auto mountWithRetries(uint32_t attempts) -> bool {
    // 1-bit SD_MMC on the board's dedicated SD pins. setPins() must precede
    // begin(); the 4th arg (1-bit mode) keeps us off pins the camera uses.
    if (s_suspended) {
        LOG_WARNING(TAG_STRG, "SD init refused — card suspended (another owner holds it)");
        return false;
    }
    storage::SdLock guard;
    if (!guard.held()) {
        return false;
    }
    SD_MMC.setPins(cfg::SdMmcPins::SD_MMC_CLK, cfg::SdMmcPins::SD_MMC_CMD,
                   cfg::SdMmcPins::SD_MMC_D0);
    for (uint32_t attempt = 1; attempt <= attempts; ++attempt) {
        LOG_INFO(TAG_STRG, "SD init attempt %lu/%lu", static_cast<unsigned long>(attempt),
                 static_cast<unsigned long>(attempts));
        if (SD_MMC.begin("/sdcard", true)) {
            LOG_INFO(TAG_STRG, "SD card initialized (SD_MMC 1-bit mode)");
            s_mounted = true;
            return true;
        }
        LOG_WARNING(TAG_STRG, "SD init attempt %lu failed", static_cast<unsigned long>(attempt));
        if (attempt < attempts) {
            const uint32_t backoff = cfg::SD_INIT_RETRY_DELAY_MS << (attempt - 1U);
            delay(backoff < cfg::SD_INIT_RETRY_DELAY_MAX_MS ? backoff
                                                           : cfg::SD_INIT_RETRY_DELAY_MAX_MS);
        }
    }
    LOG_ERROR(TAG_STRG, "SD card initialization failed after %lu attempts",
              static_cast<unsigned long>(attempts));
    s_mounted = false;
    return false;
}

}  // namespace

// cppcheck-suppress unusedFunction
auto storage::initStorage() -> bool { return mountWithRetries(cfg::SD_INIT_RETRY_COUNT); }

auto storage::mountAtBoot() -> bool {
    if (s_mounted) {
        return true;
    }
    return mountWithRetries(cfg::SD_BOOT_INIT_RETRY_COUNT);
}

auto storage::ensureMounted() -> bool {
    if (s_suspended) {
        return false;
    }
    if (s_mounted) {
        return true;
    }
    return initStorage();
}

auto storage::isMounted() -> bool { return s_mounted; }

// cppcheck-suppress unusedFunction
auto storage::unmount() -> bool {
    SdLock guard;
    if (!guard.held()) {
        LOG_ERROR(TAG_STRG, "unmount: SD bus busy, card left mounted");
        return false;
    }
    if (!s_mounted) {
        return true;  // idempotent: nothing to tear down
    }
    // Drops the VFS mountpoint AND deinits the SDMMC host, so a subsequent
    // sdmmc_host_init() by another owner starts from a clean slot.
    SD_MMC.end();
    s_mounted = false;
    LOG_INFO(TAG_STRG, "SD card unmounted (VFS released)");
    return true;
}

// cppcheck-suppress unusedFunction
void storage::setSuspended(bool suspended) {
    if (s_suspended == suspended) {
        return;
    }
    s_suspended = suspended;
    LOG_INFO(TAG_STRG, "SD access %s", suspended ? "suspended" : "resumed");
}

// cppcheck-suppress unusedFunction
auto storage::isSuspended() -> bool { return s_suspended; }

// Ensure a single-level directory exists. SD.open(..., FILE_WRITE) does not
// create missing parent directories, so a write to "/photos/foo.jpg" fails
// unless "/photos" already exists.
auto storage::ensureDir(const char* dir) -> bool {
    if (!dir || dir[0] == '\0') {
        return false;
    }
    if (s_suspended) {
        return false;
    }
    SdLock guard;
    if (!guard.held()) {
        return false;
    }
    if (SD_MMC.exists(dir)) {
        return true;
    }
    if (SD_MMC.mkdir(dir)) {
        LOG_INFO(TAG_STRG, "ensureDir: created directory '%s'", dir);
        return true;
    }
    LOG_WARNING(TAG_STRG, "ensureDir: failed to create directory '%s'", dir);
    return false;
}

// Ensure the parent directory of `path` exists (single level, sufficient here).
static void ensureParentDir(const char* path) {
    const char* slash = strrchr(path, '/');
    if (!slash || slash == path) {
        return;  // no parent, or parent is root ("/")
    }

    std::array<char, cfg::FILENAME_BUF_SIZE> dir{};
    size_t dirLen = static_cast<size_t>(slash - path);
    if (dirLen >= dir.size()) {
        return;  // path too long to handle; SD.open will report the failure
    }
    memcpy(dir.data(), path, dirLen);
    dir[dirLen] = '\0';

    storage::ensureDir(dir.data());
}

// cppcheck-suppress unusedFunction
auto storage::saveFile(const char* path, const uint8_t* buf, size_t len) -> bool {
    if (!buf || len == 0) {
        LOG_ERROR(TAG_STRG, "saveFile: invalid buffer (buf=%p, len=%zu)", buf, len);
        return false;
    }
    if (len > cfg::MAX_JPEG_SIZE) {
        LOG_ERROR(TAG_STRG, "saveFile: buffer exceeds MAX_JPEG_SIZE (%zu > %zu)", len,
                  cfg::MAX_JPEG_SIZE);
        return false;
    }
    const Part part = {buf, len};
    return saveFileParts(path, &part, 1);
}

auto storage::saveFileParts(const char* path, const Part* parts, size_t count) -> bool {
    if (path == nullptr || parts == nullptr || count == 0) {
        LOG_ERROR(TAG_STRG, "saveFile: invalid parts (parts=%p, count=%zu)", parts, count);
        return false;
    }
    size_t total = 0;
    constexpr size_t kMaxTotal = cfg::MAX_JPEG_SIZE + cfg::EXIF_APP1_MAX;
    for (size_t i = 0; i < count; ++i) {
        if (parts[i].len > 0 && parts[i].data == nullptr) {
            LOG_ERROR(TAG_STRG, "saveFile: part %zu has no buffer", i);
            return false;
        }
        if (parts[i].len > kMaxTotal - total) {
            LOG_ERROR(TAG_STRG, "saveFile: parts exceed %zu bytes", kMaxTotal);
            return false;
        }
        total += parts[i].len;
    }
    if (total == 0) {
        LOG_ERROR(TAG_STRG, "saveFile: nothing to write to '%s'", path);
        return false;
    }
    // Refuse rather than write behind the back of whoever holds the card now
    // (USB MSC drives it at the raw-sector level while suspended).
    if (s_suspended) {
        LOG_WARNING(TAG_STRG, "saveFile: SD suspended, dropping '%s'", path);
        return false;
    }

    SdLock guard;
    if (!guard.held()) {
        LOG_ERROR(TAG_STRG, "saveFile: SD bus busy, dropping '%s'", path);
        return false;
    }
    ensureParentDir(path);

    File file = SD_MMC.open(path, FILE_WRITE);
    if (!file) {
        LOG_ERROR(TAG_STRG, "saveFile: cannot open '%s' for writing", path);
        // A card that was mounted but can no longer be opened is gone (pulled
        // mid-session / gone bad). Drop the mount latch so the next
        // ensureMounted() actually re-runs initStorage() instead of trusting a
        // stale `true` for the rest of the awake session.
        s_mounted = false;
        return false;
    }

    size_t written = 0;
    for (size_t i = 0; i < count; ++i) {
        if (parts[i].len == 0) {
            continue;
        }
        const size_t n = file.write(parts[i].data, parts[i].len);
        written += n;
        if (n != parts[i].len) {
            break;  // short write: the card is full or gone
        }
    }
    file.close();

    if (written != total) {
        LOG_ERROR(TAG_STRG, "saveFile: partial write on '%s' (%zu/%zu bytes)", path, written,
                  total);
        return false;
    }

    LOG_INFO(TAG_STRG, "saveFile: '%s' written (%zu bytes)", path, written);
    return true;
}

uint64_t storage::sdFreeBytesCached() { return s_freeBytes.load(); }

void storage::refreshSdFreeBytes() {
    if (s_freeBytesSampled &&
        static_cast<uint32_t>(millis() - s_freeBytesSampledAtMs) < kFreeBytesSampleIntervalMs) {
        return;
    }
    // Stamp the ATTEMPT, not just the success. Stamping only on success meant
    // the guard above never short-circuited while the card was unmounted or
    // USB-suspended, so every single loop iteration fell through to the two
    // checks below instead of one integer compare.
    s_freeBytesSampledAtMs = millis();
    s_freeBytesSampled = true;

    // Never re-mount or fight USB MSC for the card just to refresh a display
    // figure: leave the last sample in place and try again next interval.
    if (storage::isSuspended() || !storage::isMounted()) {
        return;
    }
    storage::SdLock guard;
    if (!guard.held()) {
        return;  // contended — the stale sample is better than a stall
    }
    const uint64_t total = SD_MMC.totalBytes();
    const uint64_t used = SD_MMC.usedBytes();
    s_freeBytes.store(total > used ? total - used : 0);
}
