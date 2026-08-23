---
id: 2026-08-23-1405-23536a1b-photo-quality
title: Photo quality — correct colour and exposure on every capture
spec: esp32
status: agreed
objection_count: 0
created: 2026-08-23
---

# ESP32 Review — Photo quality

## 1. Verdict

**Feasible. No objections.** No new pin, no new peripheral, no new dependency,
no new task, and no new core. The dual-core split the brief asks for already
exists (§4.4). The whole change lives in `lib/CameraHandler/`, plus an additive
settings surface on the two existing transports.

Every register claim below was verified against `espressif/esp32-camera`
driver source, not against tutorials. Two independent research passes agreed on
each of the three traps in §4.2.

One cost is real and is not hidden: the settling wait is time, and it is only
free to the extent boot already spends that time. §4.3.4 gives the measurement
that decides the constant.

## 2. Active Objections

None.

## 3. Resolved Objections

None raised — the contract was drafted from a source-verified survey rather
than from the usual `CameraWebServer.ino` recipe, so the usual objection
(exposing raw sensor values with per-sensor meanings) never arose.

Recorded here because it is the objection this feature *would* have attracted:
`feature.md` §2 mandates that no raw camera value appears in the exchange. That
is load-bearing, not stylistic — see §4.2, where the same setter has
incompatible semantics on OV2640 vs OV3660/OV5640, and one of them silently
destroys low-light performance if driven from a generic slider.

## 4. Implementation Plan

### 4.1 Root cause

`camera_real::init()` (`lib/CameraHandler/CameraReal.cpp:52-96`) calls
`esp_camera_init()` and returns. `camera_real::capture()` (`:98-113`) calls
`esp_camera_fb_get()` once. There is **no warm-up anywhere in the tree** —
`grep -rn 'warm\|discard\|settle'` over `src/`, `lib/`, `include/` returns
nothing camera-related.

Because the device deep-sleeps and re-runs `setup()` on every EXT1 wake
(`src/main.cpp:160` → `:222`), the sensor's AEC/AGC/AWB closed loops have not
converged when the keeper frame is taken. This is per-capture, not per-boot.

Three driver-default defects sit underneath it:

1. **`esp_camera_init()` caps OV2640 gain at 2×.** `driver/esp_camera.c:352`:
   ```c
   if (s_state->sensor.id.PID == OV2640_PID) {
       s_state->sensor.set_gainceiling(&s_state->sensor, GAINCEILING_2X);
       s_state->sensor.set_bpc(&s_state->sensor, false);
       s_state->sensor.set_wpc(&s_state->sensor, true);
       s_state->sensor.set_lenc(&s_state->sensor, true);
   }
   ```
   The OV2640's own init table sets `COM9_AGC_GAIN_8x`. The driver then drops
   it to 2× and disables bad-pixel correction. `realhw` (OV2640) is the default
   env, so this ships on every default build.

2. **The mains band filter is never selected.** OV2640's `COM3` (bank-1 `0x0C`)
   is never written by the driver — zero hits in `ov2640.c` and
   `ov2640_settings.h`; the `COM3_BAND_50Hz/60Hz/AUTO` constants in
   `ov2640_regs.h` are dead code. It sits at its reset default (60 Hz). The
   banding filter itself *is* enabled (`COM8_BNDF_EN`) and both periods are
   programmed (`BD50`/`BD60`), so only the selector is wrong.
   OV3660/OV5640 hard-code the opposite: `{0x3c01,0xa4},{0x3c00,0x04}`, source
   comment `//50Hz`. There is no `set_*` API for this
   ([esp32-camera#233](https://github.com/espressif/esp32-camera/issues/233),
   open since 2021, no maintainer reply) — `set_reg` is the only route.

3. **OV2640 gets no tuning at all.** Only OV3660 gets three lines
   (`CameraReal.cpp:86-92`) copied from `CameraWebServer.ino`.

### 4.2 Per-sensor traps (why the contract forbids raw values)

`ov3660.c:391-890` and `ov5640.c:466-958` are **byte-identical** — diffed, zero
differences. The real matrix is OV2640 vs OV3660/OV5640, not three sensors.

**(a) `set_gainceiling` is unusable on OV3660/OV5640.**
```c
static int set_gainceiling(sensor_t *sensor, gainceiling_t level) {
    int ret = 0, l = (int)level;
    ret = write_reg(sensor->slv_addr, 0x3A18, (l >> 8) & 3)
       || write_reg(sensor->slv_addr, 0x3A19, l & 0xFF);
```
0x3A18/0x3A19 is the AEC gain ceiling in **6.4 fixed point** (gain × 16). The
init table writes `0x00F8` = 248 = **15.5×** (identical in mainline Linux
`drivers/media/i2c/ov5640.c`). Passing the enum `GAINCEILING_16X` (value 3)
writes 3 → a **0.19× ceiling**. Any UI binding a 0-6 slider to this destroys
low-light performance. **Never call it on OV3660/OV5640.** On OV2640 the enum
semantics are correct (`COM9[7:5]`).

**(b) `set_aec2` means two different things.** OV2640: DSP `CTRL0` bit6, AEC
algorithm select, written **inverted**. OV3660/OV5640: `0x3a00` bit2, and the
driver's own source comment is `//night mode enable`. This is why `low_light`
is a semantic knob (§4.5) and not an `aec2` passthrough.

**(c) `set_dcw` means two different things.** OV2640: `CTRL2` bit5, real
downsizing. OV3660/OV5640: `0x5183` bit7 inverted, source comment
`//Advanced AWB`. Already correct at init on both — do not touch it.

**(d) Ranges differ.** brightness ±2 / ±3, contrast ±2 / ±3, saturation ±2 / ±4,
`ae_level` ±2 / ±5, `agc_gain` 0-30 (LUT index) / 0-64 (real gain). And
`set_brightness` on OV3660/OV5640 has **no bounds check** — an out-of-range
value silently becomes 0.

**(e) `set_sharpness` and `set_denoise` are hard `return -1` stubs on OV2640**
(`ov2640.c:457,462`). On OV3660/OV5640 they work but `set_sharpness` *clears*
the auto-sharpen bit (0x5308 bit6), trading auto behaviour for a fixed level
that amplifies sensor noise. Neither is called by this feature.

**(f) `set_awb_gain` is not a bit on OV3660/OV5640** — it is literally
`set_wb_mode(sensor, enable ? old_mode : 0)` (`ov5640.c:774`). On OV2640 it is a
real block enable (DSP `CTRL1` bit2).

**(g) `set_reg`/`get_reg` bank encoding on OV2640**: bit 8 of `reg` selects the
bank (`read_reg(sensor, (reg >> 8) & 0x01, reg & 0xFF)`, `BANK_DSP`=0,
`BANK_SENSOR`=1). Sensor-bank `0x0C` is addressed as **`0x10C`**.
⚠️ Never write `BANK_SEL` (0xFF) directly via `set_reg` — `ov2640.c` caches the
current bank in a file-static `reg_bank`, and a raw 0xFF write desyncs that
cache so subsequent driver writes land in the wrong bank.

### 4.3 Warm-up

#### 4.3.1 Two distinct problems

| Problem | Mechanism | Fix |
|---|---|---|
| Dark / green / colour-cast | AEC/AGC/AWB not converged | discard frames over **wall-clock time** |
| Stale frame (from init) | frames queued in the ring buffer | `fb_count=2` + `CAMERA_GRAB_LATEST` |

`CAMERA_GRAB_LATEST` does **not** help convergence — from `cam_hal.c` it only
sets `frame_buffer_queue_len = frame_cnt - 1` so a completed frame evicts the
oldest. It is an outright **no-op at `fb_count=1`**, which is what
`CameraReal.cpp:76` has today. Both changes are needed, for different reasons.

Discard by **wall-clock, not frame count**: frame rate varies ~5× with
resolution, so "5 frames" is ~200 ms at QVGA and ~1 s at QXGA.

#### 4.3.2 Making the wait free

`config.fb_count = 2` + explicit `config.grab_mode = CAMERA_GRAB_LATEST`, and
`camera::init()` moved earlier in `setup()`. The sensor then free-runs and
converges concurrently with logger init, SD mount, `PhotoStore` reconcile and
radio bring-up. At capture time only the **remaining** budget is paid.

**Measured on the bench** (real OV3660, 2026-08-23) — an earlier draft of this
section called the warm-up "free", which it is not:

| marker | before | after |
|---|---|---|
| logger initialised | 444 ms | 444 ms |
| camera init complete | 1335 ms | **859 ms** |
| cold boot reached | 1376 ms | 1404 ms |
| sensor free-run before a wake-path capture | ~41 ms | **~545 ms** |

`camera::init()` itself costs ~415 ms on OV3660, so moving it does not shorten
`setup()` — it converts boot work that was happening anyway into convergence
time. The drain then pays the §4.3.3 three-frame floor, measured at **165 ms**
(~55 ms/frame at QXGA), not the full budget. 800 ms is the right number: it
leaves ~234 ms of headroom on the wake path, enough for the 3-4 frames
convergence needs, and a scene whose metering is still moving correctly spends
more.

```cpp
// CameraReal.cpp
constexpr uint32_t WARMUP_BUDGET_MS = 800;   // cfg::CAMERA_WARMUP_BUDGET_MS
uint32_t s_warmUntilMs = 0;                  // armed by init() and applySettings()

// Signed comparison so millis() rollover (49.7 days) cannot wedge the loop.
inline bool warmupPending() {
    return static_cast<int32_t>(s_warmUntilMs - millis()) > 0;
}
```

#### 4.3.3 Convergence detector

Replaces the fixed deadline with "wait until the sensor's own metering stops
moving, capped at the budget". The sensor already did the metering — read it
back rather than classifying the scene (§4.6).

```
drainUntilWarm():
  prev = readSceneStats()
  while warmupPending():
      fb = esp_camera_fb_get(); if (!fb) break; esp_camera_fb_return(fb)
      cur = readSceneStats()
      if (settled(prev, cur)) break        // two consecutive agreeing reads
      prev = cur
```

`settled()` compares `exposure * gain` within a tolerance (§4.6). Poll
**between grabs**, never in a tight loop without a grab: OV auto-exposure only
converges while frames stream, which is the real explanation for
[#305](https://github.com/espressif/esp32-camera/issues/305) (a reporter seeing
a constant AEC value never called `esp_camera_fb_get()`).

Verified on hardware: `[CAM] warmup converged after 3 frames in 165 ms
(light=1455104)`. A non-zero, non-saturated `light` confirms the OV3660
exposure/gain registers decode correctly, and the early exit fired instead of
spending a deliberately inflated 15 s bench budget.

`WARMUP_MIN_FRAMES = 3` puts a ~165 ms floor on any capture that arrives while
the budget is still live. A capture arriving after the deadline pays nothing at
all — `warmUp()` returns before touching the sensor.

Watchdog: the drain runs on the Core-1 `photo_capture` task, which is not
subscribed to the task WDT, and the Core-0 waiter already uses a chunked
500 ms take that feeds the WDT (`src/CaptureService.cpp:255-264`). The budget
(800 ms) is below that chunk, so no WDT change is needed. The loop is bounded
by `warmupPending()` and by the `fb == nullptr` break.

#### 4.3.4 Latency — the one real cost

`tests/e2e/02_nominal_capture/test_capture_latency_unchanged.py` gates
wake→`[SAVED]` at **+50 ms** against a recorded baseline. It runs the `wokwi`
env, which compiles `CameraMock`, so the drain must not exist on the mock path
— if that test moves, the drain has leaked.

On real hardware the number to measure is shutter→`[SAVED]` before and after.
Expected ≈ `max(0, 800 ms − time already spent between init and capture)`. If
boot already spends 800 ms there, the cost is zero. `WARMUP_BUDGET_MS` is one
constant in `Config.h`; tune it from the bench, do not guess.

### 4.4 Core affinity — already satisfied

The brief's "Core 0 networking / Core 1 camera" already exists:

| Task | File:line | Core | Prio | Stack |
|---|---|---|---|---|
| `photo_capture` | `src/CaptureService.cpp:357-359` | **1** | 2 | 12288 |
| `log_ble_stream` | `lib/BleConnectivity/BleLogStreaming.cpp:295` | 0 | 1 | 4096 |
| `log_flush` | `lib/Logger/Logger.cpp:303` | 0 | 1 | 4096 |
| Arduino `loopTask` + event task + Wi-Fi/BLE | `platformio.ini:46-52` | 0 | — | — |

Enforced with `-DARDUINO_RUNNING_CORE=0` / `-DARDUINO_EVENT_RUNNING_CORE=0`
plus `build_unflags` (`platformio.ini:56-58`) because the board JSON hard-codes
core 1. Committed by
`features/2026-08-02-1830-52f27a19-core-affinity-split`.

The drain runs on the existing Core-1 task. **No new task, no new core work.**

### 4.5 Fixed profile — internal, never exposed

`applyBaseProfile(sensor_t*)` replaces the `#if CAMERA_SENSOR == OV3660` block
at `CameraReal.cpp:85-92`. Every line corrects a driver default; none is a
taste choice.

**OV2640**
| Call | Why |
|---|---|
| `set_gainceiling(s, GAINCEILING_16X)` | undo the driver's forced 2× (§4.1.1). Correct enum semantics on this sensor. The fix for dark indoor shots. |
| `set_bpc(s, 1)` | undo `esp_camera_init`'s explicit `false`. |

Leave `wpc` / `lenc` / `raw_gma` / `dcw` / AWB / AEC / AGC alone — already
correct. Never call `set_sharpness` / `set_denoise` (§4.2e).

**OV3660 / OV5640**
| Call | Why |
|---|---|
| `set_brightness(s, +1)` | vendor tweak from `CameraWebServer.ino`, named constant. |
| `set_saturation(s, -2)` | same; this family oversaturates. Note the native range here is ±4, so −2 is a half-step, not a rail. |

`set_vflip` moves out of the profile into the user-facing `orientation` knob.
**Never call `set_gainceiling`** (§4.2a) — leave the 15.5× default.

**`camera_config_t` (both)**
- `fb_count = 2`; `grab_mode = CAMERA_GRAB_LATEST` set **explicitly**, not left
  to the `= {}` zero-init that currently yields `CAMERA_GRAB_WHEN_EMPTY`.
- `xclk_freq_hz` stays **20 MHz**. XCLK is LEDC PWM at 1-bit resolution, so from
  the 80 MHz APB only 20/10/8 MHz divide exactly; 16 and 24 MHz are dithered.
  It is also the only value the register tables are tuned at — and OV2640's
  BD50/BD60 banding counts are tied to line time, so changing XCLK detunes the
  band filter this feature is trying to fix.
- `jpeg_quality` stays **10**. `cam_hal.c` budgets the JPEG frame buffer at
  **W×H/5** bytes (SXGA → 262 KB, UXGA → 384 KB, QXGA → 629 KB). Below ~8-10 the
  encoder overruns it → `FB-OVF` / truncated frames. This, not PSRAM, is the
  real reason "quality under 10" breaks
  ([#203](https://github.com/espressif/esp32-camera/issues/203)).
- `realhw` (OV2640) moves `FRAMESIZE_UXGA` → **`FRAMESIZE_SXGA`**. UXGA on
  OV2640 is the exact configuration implicated in
  [#314](https://github.com/espressif/esp32-camera/issues/314): a bright region
  produces a colour cast at 1600×1200 that disappears at 1280×1024, independent
  of compression. `realhw_ov3660` keeps QXGA.

### 4.6 Scene stats — ask the sensor, don't classify it

The TFLM scene-classifier in the original brief is **not implemented**, by
decision. Rationale, recorded so it is not revisited by accident: ~300 KB flash
plus a ~160 KB tensor arena plus a training pipeline fed with this sensor's own
frames, to emit a 3-way label — and it would classify a frame the sensor's AEC
has *already* adapted to. A control loop wrapped around a working control loop.
It is also the wrong shape for this product: the device wakes, takes one still,
and sleeps. There is no framerate to protect.

`readSceneStats()` reads the metering the sensor already did:

| Sensor | Exposure | Gain |
|---|---|---|
| OV2640 | `0x110` (AEC), `0x145` (REG45), `0x104` (REG04) — bank-1, §4.2g | `0x100` (GAIN) |
| OV3660/OV5640 | `0x3500`/`0x3501`/`0x3502` | `0x350A`/`0x350B` (6.4 fixed point) |

Cost: ~6 I²C byte reads, well under 1 ms, zero flash, zero RAM. Two uses:

1. **Convergence detection** (§4.3.3) — the valuable one.
2. **`low_light: auto`** — `exposure × gain` is a monotone proxy for scene
   light. Railed high ⇒ dark ⇒ apply the `on` mapping of §4.7.

`get_reg` returns `-1` on failure; treat a negative read as "unknown", skip the
comparison for that iteration, and fall back to the full budget. Never let a
failed I²C read shorten the warm-up.

### 4.7 Settings mapping

Four semantic knobs. The per-sensor traps of §4.2 stay behind this table.

| Field | Wire type | OV2640 | OV3660 / OV5640 |
|---|---|---|---|
| `light_frequency` | `hz50`\|`hz60`\|`auto`, default **`hz50`** | `set_reg(0x10C, 0x06, 0x04/0x00/0x02)` (COM3) | `set_reg(0x3c00, 0x04, 0x04/0x00)`; `auto` ⇒ `set_reg(0x3c01, 0x80, 0x00)` |
| `exposure_bias` | int `-2..+2`, default **0** | `set_ae_level(n)` (native ±2) | `set_ae_level(n * 2)` (native ±5, clamp) |
| `low_light` | `on`\|`off`\|`auto`, default **`auto`** | on ⇒ `set_gainceiling(GAINCEILING_16X)` + `set_aec2(0)`; off ⇒ `GAINCEILING_8X` | on ⇒ `set_aec2(1)` (night mode); off ⇒ `set_aec2(0)` |
| `orientation` | `normal`\|`flip`\|`mirror`\|`rotate180`, default **`normal`** | `set_vflip` / `set_hmirror` | same |

Read-only in the response: `sensor` (`OV2640`/`OV3660`/`OV5640`, from
`camera::profileName()`), `resolution` (from `PHOTO_FRAMESIZE`), `jpeg_quality`.

Ordering constraints, verified from source:
- `set_aec_value` requires `set_exposure_ctrl(s, 0)` first, and `set_agc_gain`
  requires `set_gain_ctrl(s, 0)`, because the auto loops overwrite those
  registers on the next frame. **This feature calls none of the four** — it
  biases the auto loops via `ae_level` instead of replacing them. Recorded so
  nobody adds a manual-exposure knob without reading this.
- `set_wb_mode` requires `set_whitebal` enabled to have any effect, and on
  OV2640 also the AWB-gain block. **Not used** — see `feature.md` §5.
- Register writes take effect on **subsequent frames**, not immediately, so
  `applySettings()` re-arms `s_warmUntilMs` (§4.3.2).

Rejection: an unknown enum or out-of-range int is rejected wholesale — HTTP 400,
BLE no `CAM:` echo — and the settings in force are left unchanged. Clamp only
where the wire value is valid but the sensor range is narrower
(`exposure_bias` on OV3660/OV5640).

### 4.8 Persistence

New NVS namespace `"camera"` (`cfg::NVS_CAMERA_NAMESPACE`), keys `lightfreq`,
`expbias`, `lowlight`, `orient` — all `uint8_t`, ≤15 chars per NVS key limit.
The existing `"photos"` namespace stays isolated to the id counter
(`include/Config.h:184-185`). Read once in `init()`; written on a successful
`applySettings()`. Absent keys ⇒ the §4.7 defaults, so an un-provisioned device
still improves.

### 4.9 Memory

- Second frame buffer: +W×H/5 in PSRAM — **+262 KB** (SXGA, `realhw`) or
  **+629 KB** (QXGA, `realhw_ov3660`), against 8 MB octal PSRAM. `PreviewStore`
  also allocates from PSRAM (`PreviewStore.cpp:127,152`) with an internal-RAM
  fallback bounded by `cfg::PREVIEW_INTERNAL_FALLBACK_MAX` (8192); that
  fallback path is unaffected.
- Settings struct: 4 × `uint8_t` + padding. Negligible.
- No heap allocation added on the capture path. Well inside the 512 KB budget.

### 4.10 Interaction with fast-photo-preview

`src/CaptureService.cpp:131-139` deliberately **holds** the archived frame so
the preview is downscaled from the exact same buffer, and its comment reasons
explicitly from `fb_count` being 1:

> `// costs nothing to hold — fb_count is 1, but the next capture is blocked by`
> `// this single-threaded task being busy either way, not by frame ownership.`

With `fb_count = 2` that comment is stale and must be rewritten. The behaviour
stays correct — `esp_camera_fb_get()` marks a buffer in use until returned, so
holding one leaves exactly one for the driver — but the driver now keeps
filling that other buffer during the SD write, adding PSRAM write contention to
the write path. **Measure `[SAVED]` timing on real hardware**; if it regresses,
the fallback is to stop the drain after the keeper grab rather than reverting
`fb_count`.

### 4.11 Files

| File | Change |
|---|---|
| `lib/CameraHandler/CameraReal.cpp` | `fb_count`/`grab_mode`, `applyBaseProfile()`, `applySettings()`, `drainUntilWarm()`, `readSceneStats()`, NVS load/save |
| `lib/CameraHandler/CameraHandler.h` / `.cpp` | extend the 4-function API with settings get/set + `CameraSettings` POD |
| `lib/CameraHandler/CameraMock.cpp` | mirror the new API so `wokwi` still builds; **no drain on this path** (§4.3.4) |
| `src/main.cpp` | move `camera::init()` earlier than `:160`; preserve the `camOk` RGB self-test verdict and the `while(true)` halt at `:170-175` |
| `src/CaptureService.cpp` | drain before `camera::capture()` at `:112`; rewrite the `fb_count is 1` comment at `:131-139` |
| `include/Config.h` | `CAMERA_WARMUP_BUDGET_MS`, NVS namespace/keys, defaults |
| `lib/HttpServer/HttpServer.cpp` | `GET`/`PUT /camera` (route pattern at `:636-638`) |
| `src/CommandSurface.cpp` | `GET_CAM` / `SET_CAM:` opcodes |
| `platformio.ini` | new `[env:realhw_ov5640]`; OV2640 `PHOTO_FRAMESIZE=FRAMESIZE_SXGA`; `CAMERA_LIGHT_FREQ_DEFAULT` |
| `build.sh` / `deploy.sh` | `-c OV5640` → `realhw_ov5640`; fix the bare `realhw_ov2640` token at `build.sh:63-64` that maps to no existing env |

### 4.12 Wire surface

`GET_PREF` / `SET_PREF:<v>` / `PREF:<v>` and `PUT /prefs` were **deleted** from
the contracts by commit `b0e3a20`
(`contracts/ble/gatt-profile.yaml:44-47,180-181` document the removal), and
`ui/tests/e2e/android/flows/settings-wifi-provisioning.yaml:9-10` asserts that
surface stays gone. So this is net-new vocabulary and the old names must not be
reused.

- HTTP: `GET /camera` → `CameraSettings`; `PUT /camera` → 200 echo / 400 `Error`.
  Per-resource route, consistent with `/wifi/*`.
- BLE: `GET_CAM` → `CAM:<csv>`; `SET_CAM:<key>=<value>` → `CAM:<csv>`.
  Parses on the FIRST `:` like every other prefixed opcode. Unknown key or value
  ⇒ no echo (matching the retired `SET_PREF` rejection semantics).

Both wires are mandatory: the exclusive-energy-modes invariant keeps exactly one
radio up, so a single-transport control is unreachable half the time.

### 4.13 Tests

Unit (`tests/unit/`, Unity):
- `test_camera_config/` — extend: `fb_count == 2`, `grab_mode` explicit, the
  SXGA/QXGA framesize per env, warm-up budget constant.
- `test_camera_settings/` (new) — the §4.7 mapping table: every enum → expected
  per-sensor call, clamping of `exposure_bias` on the ±5 family, rejection of
  out-of-range values leaving state unchanged, NVS round-trip.
- `test_camera_handler/` — settings get/set through the public API on both the
  real and mock backends.

Run `./test.sh all` (build + `pio check`, fails on HIGH) and record in
`negotiation.log` as `tested:`.

## 5. Commit Plan

1. `feat(camera): warm-up before every capture` — `fb_count=2`,
   explicit `CAMERA_GRAB_LATEST`, budget-based `drainUntilWarm()`, earlier
   `camera::init()`, drain call in `CaptureService`.
2. `feat(camera): correct per-sensor driver defaults` — `applyBaseProfile()`
   replacing the OV3660-only block; OV2640 gain ceiling + bpc; OV2640 → SXGA.
3. `feat(camera): select mains light frequency` — `set_reg` band selector per
   sensor family, 50 Hz default build flag.
4. `feat(camera): read back sensor metering` — `readSceneStats()` +
   convergence detection in the drain.
5. `feat(camera): add realhw_ov5640 env` — new PlatformIO env, `build.sh` /
   `deploy.sh` mapping, fix the dangling `realhw_ov2640` token.
6. `test(camera): cover profile and warm-up config` — unit tests for 1-5.
7. `feat(contracts): add camera settings surface` — `/camera` in openapi,
   `GET_CAM`/`SET_CAM:`/`CAM:` in the GATT profile.
8. `feat(camera): persist and apply runtime settings` — settings POD, NVS,
   `applySettings()`, HTTP handlers, BLE opcodes.
9. `test(camera): cover the settings mapping` — `test_camera_settings/`.
10. `test(e2e): camera warm-up and settings witnesses` — §6.

## 6. E2E Test Plan

### 01_system_ready/test_camera_warmup_logged.py
- **User Story**: the camera settles before the device is ready to shoot.
- **Steps**: wait-serial `Camera initialized successfully`.
- **Assertions**: a `[CAM] warmup armed` line carrying the budget; it appears
  **before** the first capture; `Camera profile:` still reports the built sensor.

### 01_system_ready/test_camera_settings_defaults.py
- **User Story**: an un-provisioned device still has correct defaults.
- **Steps**: cold boot with no NVS `camera` namespace.
- **Assertions**: serial reports `lightfreq=hz50 expbias=0 lowlight=auto orient=normal`.

### 02_nominal_capture/test_warm_capture_after_wake.py
- **User Story**: a photo taken straight after wake is not a cold frame.
- **Steps**: wait `Entering deep sleep` → press shutter 300 ms → wait `[BOOT] EXT1 wakeup`.
- **Assertions**: a `[CAM] warmup` line (drained or already-settled) precedes
  `[SAVED]` on the same capture; `[SAVED]` still lands.

### 02_nominal_capture/test_capture_latency_unchanged.py (existing — must stay green)
- Guards the +50 ms budget. Runs the mock camera, so the drain must not appear
  on that path (§4.3.4). **If this moves, the drain leaked into `CameraMock`.**

### 02_nominal_capture/test_camera_settings_round_trip.py
- **User Story**: the user changes a setting and it sticks.
- **Steps**: `SET_CAM:light_frequency=hz60` over BLE (or `PUT /camera` on Wi-Fi).
- **Assertions**: `CAM:` echo carries `hz60`; a subsequent `GET_CAM` agrees;
  a `[CAM] warmup re-armed` line follows the write.

### 03_robustness_and_limits/test_camera_settings_rejected.py
- **User Story**: a bad value cannot corrupt the camera.
- **Steps**: `SET_CAM:light_frequency=hz99`, then `SET_CAM:exposure_bias=9`.
- **Assertions**: no `CAM:` echo for either; a following `GET_CAM` returns the
  prior values unchanged; capture still succeeds afterwards.

### 03_robustness_and_limits/test_camera_settings_survive_sleep.py
- **User Story**: settings survive deep sleep.
- **Steps**: set a non-default value → `Entering deep sleep` → EXT1 wake.
- **Assertions**: the post-wake settings line reports the non-default value.

Run `./test.sh e2e` and record results in `negotiation.log` as `e2e_tested:`.

## 7. Examples

- `esp32-s3/examples/Esp32-CamWebsocket` — the in-repo camera reference:
  `camera_config_t` setup, `esp_camera_fb_get()` frame lifecycle, and the GPIO
  conflict notes that this feature's pinout (`CameraReal.cpp:13-31`) follows.
- `features/2026-08-22-2355-855c85cb-fast-photo-preview/esp32_spec.md` §4.5 —
  the existing bench arithmetic for SCCB register-bank writes, settle frames and
  AEC/AWB re-convergence (220-425 ms to a usable frame after a framesize
  switch). Reused here rather than re-derived; it is also why this feature does
  **not** switch framesize at runtime.
- `features/2026-08-02-1830-52f27a19-core-affinity-split/esp32_spec.md` — the
  Core-0/Core-1 split this feature builds on unchanged (§4.4).
- `~/.platformio/packages/framework-arduinoespressif32/tools/sdk/esp32s3/include/esp32-camera/driver/include/sensor.h`
  — the exact `sensor_t` vtable linked by this build (arduino-esp32 2.0.17,
  esp32-camera ~2.0.4-era). Authoritative for what exists; the driver `.c`
  sources referenced throughout §4.2 are upstream.
- `espressif/arduino-esp32` `libraries/ESP32/examples/Camera/CameraWebServer` —
  the origin of the OV3660 vendor tweak kept in §4.5, and of most of the
  internet advice §4.2 contradicts.
