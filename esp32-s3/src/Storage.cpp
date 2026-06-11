#include "Storage.h"
#include "Config.h"
#include "Logger.h"

#include <Arduino.h>
#include <SD.h>
#include <SPI.h>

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
