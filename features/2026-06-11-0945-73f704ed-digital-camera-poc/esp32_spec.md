---
id: 2026-06-11-0945-73f704ed-digital-camera-poc
title: ESP32-S3 Digital Camera: Technical Specification for Button-Triggered Timestamped Photo Storage
status: validated
objection_count: 0
---

# ESP32-S3 Digital Camera PoC: Technical Specification

## 1. Summary
Technical specification for the ESP32-S3 digital camera PoC. Covers pinouts, memory constraints, button debouncing, SD card operations, time integration, and logging.

## 2. Active Objections
None.

## 3. Implementation Plan

### Pinout
- **SD Card (SPI)**:
  - MISO: GPIO 13
  - MOSI: GPIO 11
  - SCK: GPIO 12
  - CS: GPIO 10
- **SD Card (SD_MMC)**:
  - CMD: GPIO 38
  - CLK: GPIO 39
  - D0: GPIO 40
- **Push-button**: GPIO 4 (configurable, recommended to avoid boot mode conflicts).

### Memory Constraints
- Mock JPEG data must be stored in **Flash (rodata segment)** as `const uint8_t` (automatically mapped by the ESP32/GCC toolchain).
- Size capped at **≤ 4KB**.
- Include valid JPEG magic bytes (`0xFF, 0xD8` ... `0xFF, 0xD9`).

### Button Debouncing
- **Edge Detection**: Falling edge transition (HIGH → LOW) to prevent rapid-fire triggers.
- Non-blocking mechanism using `millis()`.
- Ensure main `loop()` execution time remains **under 1ms**.

### SD Card Operations
- **Defensive Programming**:
  - **Initialization**: Retry `SD.begin()` up to 3 times **only during `initStorage()`** (not during file writes).
  - Assert `File` object availability before writes.
  - Cross-check bytes written by `file.write()` against the buffer size.
- **Error Handling**:
  - Log SD card initialization failures, file write failures, and partial writes with timestamps (`[millis()]`).
  - Re-enable the button even if SD card operations fail.
- **Recommended Mode**: **SPI** (flexible pinout, wider compatibility).
- **Transition Strategy**: Abstract the storage driver to support **SDMMC** in Phase 2.

### Time Integration
- Use `<time.h>` to access the ESP32-S3's internal RTC.
- Use `time()` and `localtime_r()` to read the current system time.
- Use `strftime()` to format the timestamp into filenames (e.g., `/IMG_%Y%m%d_%H%M%S.jpg`).
- **Wokwi Compatibility**: Rely on Wokwi's automatic RTC synchronization (no NTP/WiFi code).

### Logging
- Serial Monitor (115200 baud) with explicit log levels and timestamps (`[millis()]`):
  - `[INFO]`: Status updates (e.g., "[12345] Button disabled during write").
  - `[WARN]`: Non-critical issues (e.g., "[12345] SD card initialization took longer than expected").
  - `[ERROR]`: Critical failures (e.g., "[12345] File write failed: <error>").

### State Management
- Use a flag (`bool isWriting`) to track file write progress.
- Disable the button when `isWriting = true`.
- Re-enable the button when `isWriting = false`.

## 4. Technical Requirements

### Files
1. **`Config.h`**:
   - Define pinouts for SPI (MISO, MOSI, SCK, CS) and button (GPIO 4).
   - Define constants (e.g., `DEBOUNCE_DELAY_MS`, `MAX_JPEG_SIZE`).
2. **`Storage.h`/`Storage.cpp`**:
   - Implement `bool initStorage()` for SD card initialization (SPI mode).
   - Implement `bool saveFile(const char* path, const uint8_t* buf, size_t len)` for file writes.
   - Include defensive programming and error handling.
3. **`main.ino`**:
   - Implement button debouncing using `millis()`.
   - Implement `void generateFilename(char* buffer, size_t bufferSize)` for timestamp-based filenames.
   - Use `isWriting` flag to manage button state.
   - Log status updates and errors to Serial Monitor.

### Dependencies
- **Arduino-ESP32 Core**: For SD card (SPI) and time libraries.
- **Wokwi Simulator**: For hardware validation.

### RAM/Flash Budget
- **Flash**: ≤ 4KB for mock JPEG data.
- **RAM**: ≤ 5KB for buffers, stack, and heap (well under 512KB limit).

### Testing
- **Unit Tests**: Validate `generateFilename()` and SD card operations in Wokwi.
- **Integration Tests**: Verify button debouncing, file writes, and logging.

## 5. Commit Plan
1. **`feat(esp32): add Config.h for pin definitions`**
   - Centralize pin definitions and constants for SPI and button.
2. **`feat(esp32): add Storage.h/Storage.cpp for SD card ops`**
   - Implement SD card initialization and file write logic.
3. **`feat(esp32): add main.ino with button logic`**
   - Implement button debouncing, filename generation, and logging.
4. **`test(esp32): validate SD card ops in Wokwi`**
   - Test SD card initialization, file writes, and error handling.
5. **`test(esp32): validate button debouncing`**
   - Test button press detection and debouncing in Wokwi.
6. **`docs(esp32): update Wokwi config`**
   - Document Wokwi configuration and validation results.

## 6. Acceptance Criteria
- [ ] Pinouts are correctly configured for SPI and button (GPIO 4).
- [ ] Mock JPEG data is stored in Flash (≤ 4KB) with valid magic bytes.
- [ ] Button debouncing is non-blocking and keeps `loop()` execution time < 1ms.
- [ ] SD card operations include defensive programming and error handling.
- [ ] Timestamp-based filenames are generated using the ESP32-S3's RTC.
- [ ] Logging uses explicit log levels (`[INFO]`, `[WARN]`, `[ERROR]`).
- [ ] Button is disabled during file writes and re-enabled afterward.

## 7. Open Questions
- **SD Card Mode**: SPI is recommended for this PoC due to its flexibility and wider compatibility.
- **Button Pin**: GPIO 4 is recommended to avoid conflicts with boot mode strapping (GPIO 0).

## 8. Examples
Relevant examples for this feature:

| Example Path | Description |
|--------------|-------------|
| [`Esp32-CamWebsocket/WebSocket_Stream_Async.ino`](../../examples/Esp32-CamWebsocket/WebSocket_Stream_Async.ino) | ESP32-CAM WebSocket streaming with SD card storage (SPIFFS). |
| [`Freenove_Ultimate_Starter_Kit_for_ESP32_S3/C/Sketches/Sketch_28.1_SDMMC_Test/Sketch_28.1_SDMMC_Test.ino`](../../examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3/C/Sketches/Sketch_28.1_SDMMC_Test/Sketch_28.1_SDMMC_Test.ino) | SD card (SDMMC) read/write test. |
| [`Freenove_Ultimate_Starter_Kit_for_ESP32_S3/C/Sketches/Sketch_32.3_Camera_SDcard/Sketch_32.3_Camera_SDcard.ino`](../../examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3/C/Sketches/Sketch_32.3_Camera_SDcard/Sketch_32.3_Camera_SDcard.ino) | Camera + SD card (SDMMC) integration for photo storage. |
| [`Freenove_Ultimate_Starter_Kit_for_ESP32_S3/C/Sketches/Sketch_02.1_ButtonAndLed/Sketch_02.1_ButtonAndLed.ino`](../../examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3/C/Sketches/Sketch_02.1_ButtonAndLed/Sketch_02.1_ButtonAndLed.ino) | Button debouncing example.