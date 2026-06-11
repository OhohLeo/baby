---
id: 2026-06-11-0945-73f704ed-digital-camera-poc
title: ESP32-S3 Digital Camera: Button-Triggered Timestamped Photo Storage
status: validated
created: 2026-06-11
---

# Feature: ESP32-S3 Digital Camera PoC

## 1. Summary
This feature simulates a digital camera trigger (button press) and storage logic (writing mock JPEG data to an SD card) for an ESP32-S3-based Proof of Concept (PoC). The goal is to validate hardware interactions (GPIO, storage) and file storage logic using Wokwi for simulation.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- Microcontroller with GPIO and storage capabilities.
- Push-button trigger for capturing images.
- Logging mechanism for debugging.

### Transport
- N/A (local storage, no BLE/HTTP transport).

### Data Schema
- **File Format**: JPEG.
- **File Naming**: Timestamp-based (e.g., `/IMG_YYYYMMDD_HHMMSS.jpg`).

### Behavior
- **Button Press Detection**: Reliable detection with debouncing.
- **File Operations**: Save image data to storage with timestamp-based filenames.
- **Error Handling**: Graceful handling of storage failures and logging.
- **State Management**: Prevent duplicate triggers during file writes.

## 3. Verdict
- **ESP32**: Feasible with hardware constraints. Compatibility confirmed with Freenove Ultimate Starter Kit for ESP32-S3.
- **UI**: N/A (Phase 1 focuses on firmware-only PoC).

## 4. Acceptance Criteria
- [ ] Button press detection with debouncing works reliably.
- [ ] Mock JPEG data is written to the SD card with **timestamp-based filenames** (e.g., `/IMG_20260611_100530.jpg`).
- [ ] Button is disabled during file writes to prevent duplicate triggers.
- [ ] Serial Monitor logs confirm successful file writes, button state changes, and errors.
- [ ] Wokwi simulation validates hardware interactions (GPIO, storage).

## 5. Open Questions
- Refer to `esp32_spec.md` for technical decisions (e.g., SPI vs. SD_MMC, button pin selection).