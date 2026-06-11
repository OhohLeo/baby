#include "Storage.h"
#include "Config.h"

#include <Arduino.h>
#include <SD.h>
#include <SPI.h>

// cppcheck-suppress unusedFunction
auto storage::initStorage() -> bool {
    for (uint8_t attempt = 1; attempt <= cfg::SD_INIT_RETRY_COUNT; ++attempt) {
        Serial.printf("[%lu] [INFO] SD init attempt %u/%u\n", millis(), attempt, cfg::SD_INIT_RETRY_COUNT);
        if (SD.begin(cfg::SpiPins::SPI_CS)) {
            Serial.printf("[%lu] [INFO] SD card initialized (SPI mode)\n", millis());
            return true;
        }
        Serial.printf("[%lu] [WARN] SD init attempt %u failed\n", millis(), attempt);
        if (attempt < cfg::SD_INIT_RETRY_COUNT) {
            delay(cfg::SD_INIT_RETRY_DELAY_MS);
        }
    }
    Serial.printf("[%lu] [ERROR] SD card initialization failed after %u attempts\n", millis(), cfg::SD_INIT_RETRY_COUNT);
    return false;
}

// cppcheck-suppress unusedFunction
auto storage::saveFile(const char* path, const uint8_t* buf, size_t len) -> bool {
    if (!buf || len == 0) {
        Serial.printf("[%lu] [ERROR] saveFile: invalid buffer (buf=%p, len=%zu)\n", millis(), buf, len);
        return false;
    }
    if (len > cfg::MAX_JPEG_SIZE) {
        Serial.printf("[%lu] [ERROR] saveFile: buffer exceeds MAX_JPEG_SIZE (%zu > %zu)\n", millis(), len, cfg::MAX_JPEG_SIZE);
        return false;
    }

    File file = SD.open(path, FILE_WRITE);
    if (!file) {
        Serial.printf("[%lu] [ERROR] saveFile: cannot open '%s' for writing\n", millis(), path);
        return false;
    }

    size_t written = file.write(buf, len);
    file.close();

    if (written != len) {
        Serial.printf("[%lu] [ERROR] saveFile: partial write on '%s' (%zu/%zu bytes)\n", millis(), path, written, len);
        return false;
    }

    Serial.printf("[%lu] [INFO] saveFile: '%s' written (%zu bytes)\n", millis(), path, written);
    return true;
}
