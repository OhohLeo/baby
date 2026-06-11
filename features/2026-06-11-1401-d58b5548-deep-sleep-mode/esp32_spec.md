---
spec: esp32
status: agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

**Feasible.** The deep-sleep lifecycle is fully supported by ESP32-S3 hardware and the Arduino/ESP-IDF framework. Key feasibility points:

| Constraint | Assessment |
|---|---|
| **RTC memory** (`RTC_DATA_ATTR int32_t`) | 4 bytes of 8 KB RTC fast memory — trivially within budget. Survives deep sleep; zeroed on power-on reset, matching the contract's cold-boot init semantics. |
| **GPIO 4 RTC capability** | GPIO 4 is in the RTC GPIO bank (GPIO 0–21) on ESP32-S3. `rtc_gpio_pullup_en()`, `rtc_gpio_pulldown_dis()` are valid. |
| **EXT1 wakeup mask** | `(1ULL << 4)` is the correct bitmask for GPIO 4. `ESP_EXT1_WAKEUP_ANY_LOW` is supported on ESP32-S3. Active-low with internal pull-up is the standard button wiring. |
| **SD SPI** | Feasible. The ESP32-S3 SPI host can drive an SD card at 3.3 V. The ~171-byte mock JPEG is well within any buffer limit. **Note:** no SD card code exists in the current firmware (`main.cpp` is an empty stub; `digital-camera-poc` has not been merged into `src/`). The implementation plan for this feature must include SD SPI init and write logic from scratch — it cannot assume pre-existing `initStorage()` / `saveMockJPEG()` functions. |
| **Deep sleep current** | ~15 µA in deep sleep is within the ESP32-S3 datasheet spec and far below the 100 mA continuous-draw constraint. |
| **Wokwi compatibility** | Wokwi supports `esp_deep_sleep_start()` (simulator fast-forwards to next wakeup), push-button parts, and `wokwi-sd-card`. The current `diagram.json` contains only the ESP32-S3 board — it must be updated to add a momentary button on GPIO 4 (with common ground) and an SD card module on SPI pins. |
| **RAM budget** | `RTC_DATA_ATTR int32_t` (4 B) + 128-byte mock JPEG buffer on stack + SD library heap (~2–4 KB for SPI DMA) ≪ 512 KB per-feature budget. |
| **Watchdog** | `esp_task_wdt_deinit()` is available in ESP-IDF 5.x / Arduino-ESP32 3.x and safe to call before `esp_deep_sleep_start()`. |
| **Contract surface** | No BLE GATT or HTTP changes — confirmed against `/contracts/ble/gatt-profile.yaml` and `/contracts/http/openapi.yaml`. No UUIDs or endpoints to validate. |

**No objections.** The contract is device-side feasible as written.

## 2. Active Objections

> None.

## 3. Resolved Objections

> None.

## 4. Implementation Plan

### Files / Modules
- `esp32-s3/src/main.cpp` — full refactor to deep-sleep lifecycle (all logic in `setup()`, empty `loop()`).
- `esp32-s3/diagram.json` — add momentary button on GPIO 4 and SD card module on SPI pins.

### Data & Memory
- `RTC_DATA_ATTR int32_t operationalBootCount = 0;` — 4 bytes of 8 KB RTC fast memory. Zeroed on power-on; survives deep sleep. Wraps to 0 on overflow.
- ~171-byte mock JPEG stored in flash (`static const uint8_t`), negligible vs 512 KB budget.
- SD library heap (~2–4 KB for SPI DMA).

### Pin Configuration
- **GPIO 4** — push-button, active-low, `INPUT_PULLUP`. In RTC GPIO bank (0–21) on ESP32-S3.
- Before `esp_deep_sleep_start()`:
  - `rtc_gpio_pullup_en(GPIO_NUM_4)` — keep pull-up active during sleep.
  - `rtc_gpio_pulldown_dis(GPIO_NUM_4)` — ensure pull-down is off.
  - `esp_sleep_enable_ext1_wakeup(BUTTON_PIN_BITMASK, ESP_EXT1_WAKEUP_ANY_LOW)` where `BUTTON_PIN_BITMASK = (1ULL << 4)`.

### Execution Flow
```
setup()
  ├── initLogger()                    // Serial.begin(115200), 2 s USB enum timeout
  ├── cause = esp_sleep_get_wakeup_cause()
  ├── operationalBootCount++
  ├── if cause == ESP_SLEEP_WAKEUP_EXT1:
  │     ├── initStorage()             // SD.begin(); on fail → log [ERROR], skip save
  │     ├── saveMockJPEG(count)       // write mock JPEG to /photos/photo_NNNNNN.jpg (dir auto-created)
  │     └── log [SAVED] or [ERROR]
  ├── configureExt1Wakeup()           // rtc_gpio_* + esp_sleep_enable_ext1_wakeup
  ├── deinitWatchdogIfActive()        // esp_task_wdt_deinit()
  ├── Serial.flush()
  └── esp_deep_sleep_start()          // never returns
```

### Log Format
- `[BOOT] cold boot, count=<N>` — on `ESP_SLEEP_WAKEUP_UNDEFINED`.
- `[BOOT] EXT1 wakeup, count=<N>` — on `ESP_SLEEP_WAKEUP_EXT1`.
- `[SAVED] /photos/photo_<N>.jpg (<bytes>)` — on successful write (size logged via `sizeof(MOCK_JPEG)`, ~171 bytes).
- `[ERROR] SD init failed` / `[ERROR] Photo save failed` — on failure.

### Watchdog & Serial Guardrails
- `esp_task_wdt_deinit()` called before sleep if TWDT is active (prevents hardware reset during low-power entry).
- `Serial.flush()` called immediately before `esp_deep_sleep_start()` to ensure all log telemetry is transmitted.

### Tests
- `esp32-s3/tests/unit/test_deep_sleep/` — verify boot counter increment, wakeup cause detection, photo file naming.
- After implementation, run `./test.sh all` to validate.

## 5. Commit Plan

1. `refactor: implement deep-sleep lifecycle in main.cpp` (commit 084c09e) — Remove loop() logic, add RTC boot counter, detect wakeup cause, configure EXT1 wakeup, save photo on button press, graceful shutdown (watchdog de-init + serial flush), enter deep sleep.
2. `test: add deep-sleep lifecycle unit tests` (commit 80d50bb) — Test filename generation, boot counter increment, wakeup cause detection, EXT1 bitmask, RTC memory accessibility.

## 6. E2E Test Plan

Wokwi-driven tests under `esp32-s3/tests/e2e/`, organized by user journey. Each
asserts against the deep-sleep serial contract: `[BOOT] cold boot`,
`[BOOT] EXT1 wakeup, count=<N>`, `[SAVED] /photos/photo_<N>.jpg`,
`[ERROR] SD init failed`, and `Entering deep sleep`.

| Test | User story | Wokwi steps | Serial assertions | Env |
|---|---|---|---|---|
| `01_system_ready/test_cold_boot_sleeps.py` | Power-on arms wakeup and sleeps without capturing. | Boot, observe logs. | `[BOOT] cold boot` present; `Entering deep sleep` present; **no** `SAVED`; no crash. | Wokwi ✅ |
| `02_nominal_capture/test_button_wake_capture.py` | Button press wakes device, captures, re-sleeps. | Wait for `Entering deep sleep`; press button (300 ms); wait for wake + save. | `[BOOT] EXT1 wakeup`; `photo_\d{6}\.jpg ... written`; `Entering deep sleep`; no crash. | Hardware only ⚠️ |
| `03_robustness_and_limits/test_missing_sd_graceful.py` | Wakeup with no SD fails gracefully. | Use `diagram_no_sd.json`; wait for sleep; press button; wait for SD error + re-sleep. | `SD init failed`; **no** `SAVED`; `Entering deep sleep`; no crash. | Hardware only ⚠️ |

> **Wokwi limitation (verified 2026-06-11):** Wokwi simulates `esp_deep_sleep_start()`
> as a **POWERON reset** — it does *not* deliver EXT1 GPIO wakeups, report a deep-sleep
> wake cause, or preserve RTC memory (the boot counter resets to 1 every cycle). The two
> wake-dependent journeys are therefore `@pytest.mark.skip`-ped in simulation and must be
> validated on real hardware via `./test.sh run`. Only the cold-boot→sleep path is
> Wokwi-verifiable. This contradicts the original §1 assumption that "Wokwi … fast-forwards
> to next wakeup"; in practice the fast-forward is a cold reset.

Run with `./test.sh e2e` (1 passed, 2 skipped). Record results in `negotiation.log` as `e2e_tested:` lines.
