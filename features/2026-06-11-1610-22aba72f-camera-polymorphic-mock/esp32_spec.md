---
spec: esp32
status: agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

**Feasible.** The polymorphic mock pattern is well-suited to the ESP32-S3 target. Compile-time selection between a static mock JPEG and the `esp_camera` driver via preprocessor flags is a proven embedded pattern with zero runtime overhead. Both OV5640 and OV2640 sensors are supported by the Espressif `esp_camera` library.

**Key risks mitigated:**
- PSRAM is required for real camera framebuffers (VGA JPEG ≈ 50–200 KB per frame). The ESP32-S3-DevKitC-1 has 8 MB PSRAM — sufficient.
- Camera active current draw (~120–250 mA for OV2640) exceeds the 100 mA continuous limit, but capture is burst-mode (active < 500 ms per boot cycle), not continuous. Acceptable within the power constraint.
- The existing `MAX_JPEG_SIZE = 4096` in `Config.h` is too small for real camera frames (see §3). Must be adjusted per build target during implementation.

No objections to `feature.md`.

## 2. Active Objections

None.

## 3. Hardware Constraints

### 3.1 GPIO Pin Mapping (Real Camera — ESP32-S3-DevKitC-1)

The reference example (`WebSocket_Stream_Async.ino`) uses AI-Thinker ESP32-CAM pin mappings (ESP32, not ESP32-S3). The ESP32-S3 requires a different mapping. The following pins must **not** be used for camera (conflicts with existing peripherals):

| GPIO | Usage | Conflict |
|------|-------|----------|
| 4 | Shutter button (EXT1 wakeup) | Must not reuse |
| 10 | SPI CS (SD card) | Must not reuse |
| 11 | SPI MOSI (SD card) | Must not reuse |
| 12 | SPI SCK (SD card) | Must not reuse |
| 13 | SPI MISO (SD card) | Must not reuse |
| 0, 3, 45, 46 | Strapping pins | Avoid for camera |

**Proposed ESP32-S3 camera pin mapping** (to be finalized with hardware team; Wokwi diagram must match):

| Signal | GPIO | Notes |
|--------|------|-------|
| D0 (Y2) | 11 | Shared with SPI MOSI — **conflict**; must reassign SD or camera |
| D1 (Y3) | 9 | |
| D2 (Y4) | 8 | |
| D3 (Y5) | 7 | |
| D4 (Y6) | 6 | |
| D5 (Y7) | 5 | |
| D6 (Y8) | 4 | **Conflict** with button — must reassign |
| D7 (Y9) | 3 | Strapping pin — avoid |
| XCLK | 14 | |
| PCLK | 13 | **Conflict** with SPI MISO — must reassign |
| VSYNC | 15 | |
| HREF | 16 | |
| SDA (SIOD) | 17 | |
| SCL (SIOC) | 18 | |
| PWDN | -1 | Not used |
| RESET | -1 | Not used |

> **CRITICAL**: The 8-bit parallel camera bus + SPI SD card + button require **at minimum 14 GPIOs** with no overlaps. The ESP32-S3-DevKitC-1 breaks out ~27 GPIOs, so this is feasible, but the exact mapping **must** be validated against the Wokwi `diagram.json` and the physical wiring. The final pin mapping will be defined as `constexpr` in `CameraHandler.cpp` (real implementation) and validated at compile time.

### 3.2 Memory Footprint

| Component | Mock Path (`CAMERA_SENSOR` unset or `WOKWI_SIMULATION`) | Real Path (`CAMERA_SENSOR=OV2640/OV5640`) |
|-----------|----------------------------------|----------------------------------|
| Mock JPEG array | ~189 bytes (flash, `const`) | N/A |
| `esp_camera` driver | N/A | ~30 KB code (flash) |
| Framebuffer (PSRAM) | N/A | 50–200 KB per frame (VGA JPEG) |
| `CameraHandler` state | ~8 bytes | ~16 bytes (config struct) |
| Stack (capture call) | ~256 bytes | ~4 KB (esp_camera internals) |
| **Total RAM (heap)** | **< 1 KB** | **~200 KB PSRAM** + ~5 KB SRAM |

- **PSRAM is mandatory** for the real camera path. The `platformio.ini` hardware environment must enable PSRAM: `-DBOARD_HAS_PSRAM`.
- `fb_count = 1` (single framebuffer) for still-capture use case. Do **not** use `fb_count = 2` (that's for streaming).
- `MAX_JPEG_SIZE` in `Config.h` (currently 4096) must be increased to **262144** (256 KB) when using a real camera sensor. Use a build-flag-conditional definition:
  ```cpp
  #if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
  constexpr size_t MAX_JPEG_SIZE = 262144;
  #else
  constexpr size_t MAX_JPEG_SIZE = 4096;
  #endif
  ```

### 3.3 Power Budget

| State | Duration | Current Draw |
|-------|----------|-------------|
| Deep sleep | Most of the time | ~10 µA |
| Boot + init | ~500 ms | ~80 mA (ESP32-S3 + peripherals) |
| Camera active (capture) | ~200–500 ms | ~200–300 mA (OV2640 peak) |
| SD write | ~50 ms | ~100 mA |

- Camera active draw exceeds 100 mA but is **burst-mode only** (< 500 ms per boot cycle). The constraint "no > 100 mA continuous draw" is satisfied because the camera is powered down immediately after capture.
- If future features require sustained camera operation (streaming), the power constraint must be revisited.

### 3.4 Sensor Selection (OV5640 vs OV2640)

Both sensors are supported by `esp_camera`. The differences are:

| Parameter | OV2640 | OV5640 |
|-----------|--------|--------|
| Max resolution | 2 MP (1600×1200) | 5 MP (2592×1944) |
| Pixel clock | Up to 20 MHz | Up to 72 MHz |
| Power (active) | ~120 mA | ~250 mA |
| `esp_camera` sensor ID | `OV2640` | `OV5640` |

- Selection via build flag: `-DCAMERA_SENSOR=OV2640` or `-DCAMERA_SENSOR=OV5640`.
- Default: `OV2640` (lower power, sufficient for VGA stills).
- The sensor type affects `camera_config_t` initialization (sensor PID detection is automatic in `esp_camera_init()`).

### 3.5 Build Flag Strategy

| Flag | Values | Purpose |
|------|--------|---------|
| `CAMERA_SENSOR` | `OV2640` / `OV5640` / `WOKWI_SIMULATION` / *(unset)* | Sensor type selects real camera; `WOKWI_SIMULATION` = mock camera + simulated deep sleep; **unset** = mock camera (default). |

**Environment mapping:**

| platformio.ini env | `CAMERA_SENSOR` | Camera Path | Deep Sleep |
|---------------------|------------------|-------------|------------|
| `[base]` *(shared config, not a build target)* | — | — | — |
| `[env:wokwi]` | `WOKWI_SIMULATION` | Mock | Simulated |
| `[env:realhw]` | `OV2640` (or `OV5640`) | Real | Real |

- `[base]` is a non-target section holding the shared platform/board/framework/build flags/linters; the concrete envs pull it in via `extends = base` and `${base.build_flags}`.
- `[env:wokwi]` extends `[base]` with `-DCAMERA_SENSOR=WOKWI_SIMULATION -Werror` (warnings-as-errors for the simulator/CI build). Default for e2e and the CI test stage.
- `[env:realhw]` extends `[base]` with `-DCAMERA_SENSOR=OV2640 -DBOARD_HAS_PSRAM`. The repo's `default_envs`, so a bare `pio run` / `./test.sh run` targets it.
- Compile-time dispatch:
  - Camera: `#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION` → real path; `#else` → mock path.
  - Deep sleep: `#if defined(CAMERA_SENSOR) && CAMERA_SENSOR == WOKWI_SIMULATION` → simulated; `#else` → real.

## 4. Implementation Plan

### Files / Modules

| File | Action | Description |
|------|--------|-------------|
| `esp32-s3/include/CameraHandler.h` | **Create** | Unified camera interface: `camera::init()`, `camera::capture()`, `camera::release()`, `camera::profileName()`. `CaptureResult` struct. |
| `esp32-s3/src/CameraHandler.cpp` | **Create** | Compile-time dispatch: includes either `CameraMock.cpp` logic or `CameraReal.cpp` logic based on `CAMERA_SENSOR` value. Contains pin mappings for real path. |
| `esp32-s3/src/CameraMock.cpp` | **Create** | Mock implementation: returns static `MOCK_JPEG` array. Moved from `main.cpp`. |
| `esp32-s3/src/CameraReal.cpp` | **Create** | Real implementation: `esp_camera_init()`, `esp_camera_fb_get()`, `esp_camera_fb_return()`. Guarded by `#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION`. |
| `esp32-s3/src/main.cpp` | **Modify** | Remove `MOCK_JPEG` array and inline capture logic. Call `camera::init()` in `setup()`, `camera::capture()` in `capturePhoto()`, `camera::release()` after save. |
| `esp32-s3/include/Config.h` | **Modify** | Make `MAX_JPEG_SIZE` conditional on `CAMERA_SENSOR`. Add camera-related constants (e.g., `CAMERA_XCLK_FREQ`). |
| `esp32-s3/platformio.ini` | **Modify** | Add a `[base]` shared-config section plus `[env:wokwi]` and `[env:realhw]` environments with appropriate build flags. |
| `esp32-s3/include/Logger.h` | **Modify** | Add `TAG_CAM` if not already present (already present — no change needed). |

### Data & Memory

- **`CaptureResult` struct**: `{ const uint8_t* data; size_t length; bool valid; }` — 13 bytes on ESP32-S3 (pointer + size_t + bool, padded).
- **Mock JPEG**: `static const uint8_t MOCK_JPEG[]` — 189 bytes in flash (moved from `main.cpp` to `CameraMock.cpp`).
- **Real framebuffer**: Managed by `esp_camera` in PSRAM. `camera_fb_t*` pointer held in `CameraReal.cpp` static scope between `capture()` and `release()`.
- **Total feature RAM**: < 1 KB (mock) / ~200 KB PSRAM (real). Well within 512 KB SRAM budget.

### Execution Flow

```
setup()
  ├── initLogger()
  ├── camera::init()
  │     ├── [CAMERA_SENSOR unset OR == WOKWI_SIMULATION] → log "Camera profile: SIMULATED", return true
  │     └── [CAMERA_SENSOR == OV2640 OR OV5640] → configure camera_config_t (pins, XCLK=20MHz,
  │           PIXFORMAT_JPEG, FRAMESIZE_VGA, jpeg_quality=12, fb_count=1),
  │           call esp_camera_init(). On failure: log error, return false.
  ├── [boot telemetry] → log "CAMERA_SIMULATED" or "CAMERA_HARDWARE:<sensor>"
  ├── operationalBootCount++
  └── [deep-sleep / wakeup logic]
        ├── [CAMERA_SENSOR == WOKWI_SIMULATION] → simulateDeepSleep() loop
        └── [otherwise] → real deep sleep via esp_deep_sleep_start()

capturePhoto()
  ├── camera::capture() → CaptureResult
  │     ├── [CAMERA_SENSOR unset OR == WOKWI_SIMULATION] → return { MOCK_JPEG, sizeof(MOCK_JPEG), true }
  │     └── [CAMERA_SENSOR == OV2640 OR OV5640] → fb = esp_camera_fb_get()
  │           ├── fb == nullptr → log error, return { nullptr, 0, false }
  │           └── else → return { fb->buf, fb->len, true }
  ├── if (!result.valid) → log "Capture failed", return
  ├── storage::saveFile(filename, result.data, result.length)
  ├── camera::release()
  │     ├── [CAMERA_SENSOR unset OR == WOKWI_SIMULATION] → no-op
  │     └── [CAMERA_SENSOR == OV2640 OR OV5640] → esp_camera_fb_return(fb), set fb = nullptr
  └── log success/failure
```

**Memory lifecycle invariant**: `camera::release()` **must** be called after every successful `camera::capture()` before the next `capture()`. The caller (`capturePhoto()`) is responsible for this. Failure to release leaks PSRAM framebuffers.

### Pin Configuration

- Real camera pins defined as `constexpr gpio_num_t` in `CameraReal.cpp` (see §3.1 for proposed mapping).
- Pin mapping is **not** exposed in `Config.h` — it is an implementation detail of the camera subsystem.
- Wokwi `diagram.json` must be updated to match the simulated camera module's pin assignments.

### Tests

| Test File | Description |
|-----------|-------------|
| `esp32-s3/tests/unit/test_camera_handler/test_camera_handler.cpp` | Unit tests for `CameraHandler` interface: `init()` returns true, `capture()` returns valid JPEG (mock), `release()` is safe to call, double-release is safe, `profileName()` returns correct string. |
| `esp32-s3/tests/unit/test_camera_mock/test_camera_mock.cpp` | Mock-specific tests: JPEG starts with `0xFF 0xD8` (SOI marker), ends with `0xFF 0xD9` (EOI marker), size matches expected, data pointer is non-null. |
| `esp32-s3/tests/unit/test_camera_config/test_camera_config.cpp` | Build-flag tests: verify `MAX_JPEG_SIZE` is correct for the active build target, verify `CAMERA_SENSOR` value (or unset for mock). |

After implementation, run `./test.sh all` to validate (main firmware build + test compilation + lint).

## 5. Commit Plan

1. `feat(camera): add CameraHandler interface header` — Create `CameraHandler.h` with `CaptureResult` struct and `camera::` namespace declarations.
2. `feat(camera): implement mock camera backend` — Create `CameraMock.cpp` with static JPEG, move `MOCK_JPEG` from `main.cpp`.
3. `feat(camera): implement real camera backend` — Create `CameraReal.cpp` with `esp_camera` init/capture/release, pin mappings.
4. `feat(camera): add CameraHandler dispatch module` — Create `CameraHandler.cpp` with compile-time `CAMERA_SENSOR` dispatch.
5. `refactor(main): use CameraHandler for photo capture` — Update `main.cpp` to call `camera::init()`, `camera::capture()`, `camera::release()`.
6. `feat(config): conditional MAX_JPEG_SIZE per build target` — Update `Config.h` with build-flag-conditional `MAX_JPEG_SIZE`.
7. `feat(build): add wokwi and realhw envs` — Add a `[base]` shared-config section plus `[env:wokwi]` (with `-Werror`) and `[env:realhw]` to `platformio.ini`.
8. `test(camera): add CameraHandler unit tests` — Unity host tests for mock capture, interface contract, build-flag config.
9. `test(e2e): add camera simulation boot test` — E2E test verifying `CAMERA_SIMULATED` telemetry on Wokwi boot.

## 6. E2E Test Plan

### 01_system_ready/test_camera_simulated_boot.py
- **User Story**: System boots in Wokwi simulation mode and identifies camera as simulated.
- **Steps**: wait-serial "CAMERA_SIMULATED" → wait-serial "Entering deep sleep"
- **Assertions**: "Camera profile: SIMULATED" in serial log; "CAMERA_SIMULATED" in serial log; no crash indicators.

### 02_nominal_capture/test_mock_capture_saves_jpeg.py
- **User Story**: Button press wakes device, mock camera returns valid JPEG, file is saved to SD.
- **Steps**: wait-serial "Entering deep sleep" → press btn1 300ms → wait-serial "[BOOT] EXT1 wakeup" → wait-serial "SAVED"
- **Assertions**: "SAVED" in serial log; file write confirmation with `.jpg` extension; no "Capture failed" in log; no crash.

### 02_nominal_capture/test_capture_after_cold_boot.py
- **User Story**: Device captures photo on cold boot (not just EXT1 wakeup).
- **Steps**: wait-serial "[BOOT] cold boot" → wait-serial "Entering deep sleep" → press btn1 300ms → wait-serial "[BOOT] EXT1 wakeup" → wait-serial "SAVED"
- **Assertions**: Cold boot log present; subsequent wakeup captures successfully; file written.

### 03_robustness_and_limits/test_camera_init_failure_graceful.py
- **User Story**: If camera initialization fails, the system logs the error and does not crash.
- **Steps**: (Requires fault injection or hardware disconnect simulation) wait-serial "Camera init failed" OR wait-serial "Entering deep sleep"
- **Assertions**: If init fails: error logged with `TAG_CAM`, no Guru Meditation Error, no panic, device continues to sleep gracefully.

### 03_robustness_and_limits/test_rapid_repeated_captures.py
- **User Story**: Rapid button presses do not leak memory or crash the system.
- **Steps**: wait-serial "Entering deep sleep" → press btn1 200ms → wait-serial "SAVED" → press btn1 200ms → wait-serial "SAVED" → press btn1 200ms → wait-serial "SAVED"
- **Assertions**: All three captures succeed; no memory leak indicators; no crash; device returns to sleep after each cycle.

## 7. Examples

| Example | Description | Path |
|---------|-------------|------|
| Esp32-CamWebsocket | Reference for `esp_camera` init, pin mappings, framebuffer lifecycle (`esp_camera_fb_get` / `esp_camera_fb_return`), JPEG capture to SPIFFS. | `esp32-s3/examples/Esp32-CamWebsocket/WebSocket_Stream_Async.ino` |
| DeepSleep module | Pattern for namespace-based module with shared header (`lib/DeepSleep/DeepSleep.h`) used by both firmware and unit tests. | `esp32-s3/lib/DeepSleep/` |
| Storage module | Pattern for `saveFile()` with buffer validation, parent directory creation, and size-limit enforcement. | `esp32-s3/src/Storage.cpp` |
