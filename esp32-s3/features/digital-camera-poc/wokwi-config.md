# Wokwi Configuration: Digital Camera PoC

## Hardware Setup

### Components
| Component | Wokwi Type | ID | Notes |
|-----------|-----------|-----|-------|
| ESP32-S3 DevKit | `board-esp32-s3-devkitc-1` | `esp` | USB_SERIAL_JTAG |
| SD Card (SPI) | `wokwi-sd-card` | `sd1` | SPI mode |
| Push Button | `wokwi-pushbutton` | `btn1` | Active LOW, GPIO 4 |

### Pin Connections
| ESP32 Pin | Component | Signal | Wire Color |
|-----------|-----------|--------|------------|
| GPIO 10 | SD Card CS | Chip Select | green |
| GPIO 11 | SD Card MOSI | SPI MOSI | green |
| GPIO 12 | SD Card SCK | SPI Clock | green |
| GPIO 13 | SD Card MISO | SPI MISO | green |
| 3V3 | SD Card VCC | Power | red |
| GND | SD Card GND | Ground | black |
| GPIO 4 | Button pin 2 | Button signal | green |
| GND | Button pin 1 | Button ground | black |

## Validation Results

### SD Card Operations
- **Initialization**: SPI mode with retry logic (3 attempts).
- **File Write**: Mock JPEG data written with byte count verification.
- **Error Handling**: Invalid paths and partial writes logged with `[ERROR]` level.

### Button Debouncing
- **Method**: Non-blocking edge detection using `millis()`.
- **Debounce Delay**: 50ms (configurable in `Config.h`).
- **Loop Timing**: Execution time < 1ms verified by loop rate monitoring.

### Timestamp Filenames
- **Format**: `/IMG_YYYYMMDD_HHMMSS.jpg`
- **Source**: ESP32-S3 internal RTC via `<time.h>`.
- **Wokwi Compatibility**: RTC automatically synchronized by simulator.

## Running in Wokwi

1. Build firmware: `pio run`
2. Open `diagram.json` in Wokwi VS Code extension.
3. Observe Serial Monitor at 115200 baud.
4. Press the green "SHOOT" button to trigger photo capture.
5. Verify `[INFO] Photo saved successfully` in serial output.

## Test Sketches

| Test | Path | Purpose |
|------|------|---------|
| SD Card Ops | `test/test_sd_card/test_sd_card.cpp` | Validates init, write, read, error handling |
| Button Debounce | `test/test_button/test_button.cpp` | Validates debouncing and loop timing |
