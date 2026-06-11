#ifndef CONFIG_H
#define CONFIG_H

#include <cstdint>

namespace cfg {

enum SpiPins : uint8_t {
    SPI_MISO = 13,
    SPI_MOSI = 11,
    SPI_SCK = 12,
    SPI_CS = 10,
};

enum ButtonPins : uint8_t {
    BUTTON = 4,
};

enum Timing : uint32_t {
    SD_INIT_RETRY_COUNT = 3,
    SD_INIT_RETRY_DELAY_MS = 200,
};

enum Storage : size_t {
    MAX_JPEG_SIZE = 4096,
    FILENAME_BUF_SIZE = 32,
};

// Directory on the SD card where captured photos are stored. Created on demand
// by the storage layer (SD.open does not auto-create parent directories).
constexpr char PHOTO_DIR[] = "/photos";

}

#endif
