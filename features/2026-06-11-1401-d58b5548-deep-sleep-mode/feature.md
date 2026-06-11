---
id: 2026-06-11-1401-d58b5548-deep-sleep-mode
title: ESP32-S3 Deep Sleep Mode for Battery Optimization
status: validated
created: 2026-06-11
---

# Feature: ESP32-S3 Deep Sleep Mode

## 1. Summary
This feature adds an event-driven Deep Sleep lifecycle to the existing ESP32-S3 digital camera PoC. The device will remain in Deep Sleep by default and wake only when the user presses the shutter button. After capturing and saving the photo, the device returns to Deep Sleep. This makes the device battery-viable for real-world use.

This feature builds on `features/2026-06-11-0945-73f704ed-digital-camera-poc` (validated).

## 2. Shared Contract (firmware ↔ app)

### Hardware
- ESP32-S3 with RTC domain and EXT1 wakeup support.
- Push-button serves as both shutter trigger and wakeup source.
- SPI-based SD card for photo storage (already present from digital-camera-poc).

### Transport
- N/A (local storage, no BLE/HTTP transport).

### Data Schema
- **Boot Counter**: Persistent counter surviving deep sleep, incremented on each wake.
- **File Format**: Mock JPEG (small valid JPEG payload, ~171 bytes, with correct `0xFFD8`/`0xFFD9` markers).
- **File Naming**: `photo_<N>.jpg` where `<N>` is the boot counter (zero-padded to 6 digits).

### Behavior
- **Cold Boot**: Device initializes, logs boot cause, configures wakeup, enters Deep Sleep immediately (no photo capture).
- **Button Wakeup**: Device initializes, logs boot cause, saves timestamped mock JPEG to SD card, performs graceful shutdown, enters Deep Sleep.
- **Graceful Shutdown**: Flush serial logs before sleep; de-init watchdog if active.
- **Pin Configuration**: Ensure button pin pull-up remains active during sleep.
- **Error Handling**: SD init or write failures are logged; device proceeds to sleep regardless.

## 3. Verdict
- **ESP32**: Feasible — ESP32-S3 supports RTC memory, EXT1 wakeup, and Deep Sleep natively. Compatible with Wokwi simulation.
- **UI**: N/A (firmware-only PoC, no app interaction).

## 4. Acceptance Criteria
- [ ] Device enters Deep Sleep immediately after initialization on cold boot.
- [ ] Device wakes on button press (EXT1 wakeup).
- [ ] Boot counter persists across deep sleep cycles.
- [ ] Photo is saved to SD card only on button wakeup (not cold boot).
- [ ] Serial logs flushed and watchdog de-initialized before sleep.
- [ ] Button pin pull-up configured correctly for sleep mode.
- [ ] Main loop remains empty — all logic in setup.
- [ ] Wokwi simulation validates the cold-boot→sleep path. (The full sleep→wake→capture→sleep cycle requires EXT1 wake + RTC persistence, which Wokwi does not simulate — see `esp32_spec.md` §6; validate on hardware via `./test.sh run`.)

## 5. Open Questions
- Refer to `esp32_spec.md` for technical decisions (e.g., GPIO pin selection, RTC memory layout, ESP-IDF API usage).
