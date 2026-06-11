#include "Storage.h"
#include "Config.h"
#include "Logger.h"

#include <Arduino.h>
#include <SD.h>
#include <SPI.h>
#include <array>
#include <cstring>

// cppcheck-suppress unusedFunction
auto storage::initStorage() -> bool {
    for (uint8_t attempt = 1; attempt <= cfg::SD_INIT_RETRY_COUNT; ++attempt) {
        LOG_INFO(TAG_STRG, "SD init attempt %u/%u", attempt, cfg::SD_INIT_RETRY_COUNT);
        if (SD.begin(cfg::SpiPins::SPI_CS)) {
            LOG_INFO(TAG_STRG, "SD card initialized (SPI mode)");
            return true;
        }
        LOG_WARNING(TAG_STRG, "SD init attempt %u failed", attempt);
        if (attempt < cfg::SD_INIT_RETRY_COUNT) {
            delay(cfg::SD_INIT_RETRY_DELAY_MS);
        }
    }
    LOG_ERROR(TAG_STRG, "SD card initialization failed after %u attempts", cfg::SD_INIT_RETRY_COUNT);
    return false;
}

// Ensure the parent directory of `path` exists. SD.open(..., FILE_WRITE) does
// not create missing parent directories, so a write to "/photos/foo.jpg" fails
// unless "/photos" already exists. Creates a single level (sufficient here).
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

    if (!SD.exists(dir.data())) {
        // NOLINTNEXTLINE(bugprone-branch-clone)
        if (SD.mkdir(dir.data())) {
            LOG_INFO(TAG_STRG, "saveFile: created directory '%s'", dir.data());
        } else {
            LOG_WARNING(TAG_STRG, "saveFile: failed to create directory '%s'", dir.data());
        }
    }
}

// cppcheck-suppress unusedFunction
auto storage::saveFile(const char* path, const uint8_t* buf, size_t len) -> bool {
    if (!buf || len == 0) {
        LOG_ERROR(TAG_STRG, "saveFile: invalid buffer (buf=%p, len=%zu)", buf, len);
        return false;
    }
    if (len > cfg::MAX_JPEG_SIZE) {
        LOG_ERROR(TAG_STRG, "saveFile: buffer exceeds MAX_JPEG_SIZE (%zu > %zu)", len, cfg::MAX_JPEG_SIZE);
        return false;
    }

    ensureParentDir(path);

    File file = SD.open(path, FILE_WRITE);
    if (!file) {
        LOG_ERROR(TAG_STRG, "saveFile: cannot open '%s' for writing", path);
        return false;
    }

    size_t written = file.write(buf, len);
    file.close();

    if (written != len) {
        LOG_ERROR(TAG_STRG, "saveFile: partial write on '%s' (%zu/%zu bytes)", path, written, len);
        return false;
    }

    LOG_INFO(TAG_STRG, "saveFile: '%s' written (%zu bytes)", path, written);
    return true;
}
