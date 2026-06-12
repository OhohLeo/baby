---
id: 2026-06-11-1610-22aba72f-camera-polymorphic-mock
title: Camera Subsystem — Polymorphic Mock Pattern for Dual-Target Builds
status: validated
created: 2026-06-11
---

# Feature: Camera Subsystem — Polymorphic Mock Pattern

## 1. Summary
This feature introduces a decoupled camera handler module that exposes a unified, hardware-agnostic interface to the main application pipeline. At compile time, a build-environment flag selects between a lightweight software mock (for Wokwi CI/CD simulation) and the native Espressif camera driver (for physical hardware deployment). This enables seamless "fearless testing" across virtual and physical targets without changing application code.

The feature supports both OV5640 and OV2640 camera sensors, selectable via an additional build-time flag.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- ESP32-S3 microcontroller with camera interface.
- Supported camera sensors: OV5640 and OV2640 (selectable at build time).
- Push-button trigger for capturing images (existing feature).

### Transport
- N/A (local capture only; photo transfer to app is a separate future feature).

### Data Schema
- **Output Format**: JPEG image payload.
- **Capture Result**: Success or failure, with the JPEG payload available on success.
- **Storage Compatibility**: Captured JPEGs are compatible with the timestamp-based file naming convention established by the digital-camera-poc feature (e.g., `/IMG_YYYYMMDD_HHMMSS.jpg`).

### Behavior
- **Initialization**: Camera subsystem must initialize successfully before any capture attempt. Failures must be logged with sufficient detail for diagnostics.
- **Capture**: A single capture operation produces a JPEG payload, regardless of whether the source is a hardware framebuffer or a software mock.
- **Memory Ownership**: The interface must make it clear when captured data is valid and when it can be released, so the caller never uses stale or freed data.
- **Simulation Profile**: When built for simulation, the system must emit a distinctive boot telemetry signature identifying the profile as simulated, and captures must return a valid minimal JPEG.
- **Error Handling**: Initialization failures and capture failures must be logged. The system must not crash or hang on camera errors.

## 3. Verdict
- **ESP32**: Feasible. Compile-time polymorphism via preprocessor flags is a well-established pattern for dual-target firmware. Both OV5640 and OV2640 are supported by `esp_camera`.
- **UI**: N/A (Phase 1 is firmware-only; no app-side data exchange for raw camera capture).

## 4. Acceptance Criteria
- [ ] Unified camera handler interface hides all hardware-specific types from the main application.
- [ ] Building with the simulation flag produces a binary that boots with a `CAMERA_SIMULATED` telemetry signature and returns a valid mock JPEG on capture.
- [ ] Building with the hardware flag produces a binary that initializes the real camera driver and returns hardware-captured JPEG frames.
- [ ] Camera sensor type (OV5640 or OV2640) is selectable via a build-time flag.
- [ ] The main application code is identical regardless of build target — no `#ifdef` leakage into application logic.
- [ ] Camera initialization failures are logged and do not crash the system.
- [ ] Capture failures return a clear error (false) without leaking memory.
- [ ] Wokwi CI environment builds and runs successfully with the simulation profile.

## 5. Open Questions
- Refer to `esp32_spec.md` for technical decisions (pin mappings, frame buffer lifecycle, sensor configuration).
