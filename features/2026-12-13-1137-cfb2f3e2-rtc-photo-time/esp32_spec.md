---
id: 2026-12-13-1137-cfb2f3e2-rtc-photo-time
title: Dated photos — the camera keeps the phone's time and stamps every capture
spec: esp32
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# ESP32 Review — Dated photos

## 1. Verdict

**Feasible on ESP32-S3. No open objections.** No new pin, peripheral, task, core or library
dependency. The one incompatibility raised in round 1 (O1, the 2099 upper bound against
the toolchain's 32-bit `time_t`) has been resolved in the contract (§3). Every point the
review was asked to check is covered below against the code at this branch's base.
`feature.md` holds no technical detail, so nothing was moved out of it.

Toolchain fact the plan relies on: Arduino-ESP32 2.0.17 / ESP-IDF 4.4
(`framework-arduinoespressif32 3.20017`, GCC 8.4.0 `2021r2-patch5`, newlib
`_WANT_USE_LONG_TIME_T`), so `time_t` is 32-bit signed. Every instant the contract
allows (`1704067200..2145916799`) fits, and the codec still range-checks before any libc
call.

### 1.1 Assessment of the points under review (firmware decisions, not objections)

These are the design choices the §4 plan will expand. They are recorded here so the UI
side and the orchestrator can see what the contract leads to on the device.

**One runtime clock: the libc system time.** `settimeofday()` / `time()` is the only clock
read at runtime (capture, `GET /clock`, `GET_CLOCK`). The PCF85063A is used **only** to
seed that clock at boot and to persist it on a set. Capture no longer touches I2C, which
removes the RTC read that `src/CaptureService.cpp:71-80` does today on the Core-1 task.

- **Clock state.** A `RTC_DATA_ATTR` block (`known` flag + `utc_offset` minutes) survives
  deep sleep and software resets. It is zeroed on power-on, which is exactly the
  "lost when power is removed" rule for boards without a battery-backed RTC.
- **Do boards without an RTC keep the time across deep sleep?** Yes.
  `CONFIG_ESP_TIME_FUNCS_USE_RTC_TIMER=1` is set in the s3 `sdkconfig.h`, so IDF keeps
  system time on the RTC timer through deep sleep, and the boot-time offset lives in RTC
  registers that are retained alongside `RTC_DATA_ATTR`. This covers the dev board
  (Freenove) and Wokwi. **Known limitation:** the RTC slow clock is the internal RC, not a
  crystal, so time drifts while the board sleeps. The drift has not been measured. It is
  acceptable because every connection resets the clock. It should be bench-measured during
  implementation and logged as a `tested:` line.
- **POC boot seeding** (`poc`, `poc_ov3660` envs, `BOARD_WAVESHARE_POC`). In `setup()`,
  right after `pocHardware::init()` and **before** `camera::init()` and the wake-path
  `capture::captureBlocking()`, the firmware calls `readRtc()`. This runs on every boot,
  both cold and after deep sleep, because the crystal-backed RTC is more accurate than
  the retained RC-clocked system time.
  - VL clear, plausible range and an NVS offset present: `settimeofday()` and
    `known = true`.
  - VL set: `known = false`, even if the RTC memory says otherwise. The contract says
    "oscillator stopped ⇒ unknown".
  - I2C error (no answer at all, as opposed to VL): the firmware keeps the retained system
    time if the RTC-memory `known` flag is set, and otherwise reports unknown.
  - The setup is single-threaded at that point, so the read cannot contend with SCCB.
- **NVS offset as the "set by an app" marker.** A fresh board, or one whose RTC Waveshare
  set at the factory, can hold a VL-clear time that no phone ever handed over. The firmware
  therefore trusts the RTC only when the NVS key exists, and that key is written only by an
  accepted set. Without it the answer is `set: false` (`ClockState` requires `utc_offset`
  whenever `set` is true, and there is none to give). This is compatible with the contract.
  The wording suggestion is under §Suggestions.
- **RTC write (new `pocHardware::writeRtc`).** One 7-byte burst from `0x04` (seconds to
  years, BCD, 24 h, weekday computed) with seconds bit 7 = 0. Writing the Seconds register
  with OS = 0 is what clears the oscillator-stop flag. After the write the firmware reads
  the registers back and checks that VL reads clear. The PCF85063A year register covers
  2000-2099, which is wider than the range O1 proposes. Control registers (12/24, CAP_SEL,
  CLKOUT) are left untouched. This is a POC, so the firmware does not reconfigure a part it
  does not own the schematic for.
- **`utc_offset` persistence.** NVS (`Preferences`, namespace `clock`, one `int16` key), so
  it survives power loss on the POC. Same pattern as `PhotoStore`/`CameraReal` NVS use. The
  key is **written only when the value changes**, so flash wear is negligible even though
  the app sets the time on every connection. It is mirrored in the `RTC_DATA_ATTR` block so
  boot does not need an NVS read on the hot wake-to-capture path. On non-RTC boards the NVS
  value is ignored while `known` is false.
- **Setting the time from the NimBLE host task / AsyncTCP task.**
  - The handler does only cheap work: validate, `settimeofday()`, update the RTC-memory
    block, then answer with `CLOCK:` / `ClockState` built from the state now in force.
  - The **I2C RTC write and the NVS write are deferred to `loop()`** (an atomic
    pending flag), the same way Wi-Fi work is already deferred off the host task.
  - The power shutdown path flushes a pending write before deep sleep, so a set followed
    immediately by sleep is not lost.
  - Stack cost on the host task (8 KB, `CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE`): a
    `String` parse and a ~48-byte csv buffer, so negligible next to the ~1 KB logger frame
    it already carries.
  - Nothing here waits on HTTP, so the coexistence rule holds.
- **I2C concurrency with the camera.** On the POC, SCCB (`sccb_i2c_port = 0`, pins `-1`,
  `lib/CameraHandler/CameraReal.cpp:16-19,646-650`) and `Wire` share I2C port 0 on
  GPIO8/GPIO7. Both go through the IDF legacy I2C driver, which serialises each command
  link per port. `Wire`'s write-then-read (`endTransmission(false)` + `requestFrom`) and the
  7-byte burst each go out as a single transaction, and the two devices have different
  addresses (OV `0x3C`, PCF `0x51`). Transaction-level interleaving with a concurrent
  `SET_CAM` / `PUT /camera` SCCB write is therefore safe without a new mutex. With the RTC
  read moved out of capture and the write moved to `loop()`, the only concurrent pair left
  is a `loop()` RTC write against a host-task or AsyncTCP `SET_CAM`, which the driver
  serialises. No GPIO is added.
- **EXIF insertion: gather-write, no copy.**
  - The camera frame buffer is **not modified and not copied**. A ~106-byte APP1 is built
    on the capture task's stack (12 KB). `storage::saveFile` gains a scatter variant that
    writes SOI, the APP1 and the rest of the frame in one open file.
  - The APP1 goes right after SOI, or after an APP0/JFIF if the stream starts with one (the
    Wokwi mock does).
  - Layout, big-endian TIFF: IFD0 holds `ExifIFDPointer` only. The Exif IFD holds
    `ExifVersion` "0231", `DateTimeOriginal` (`YYYY:MM:DD HH:MM:SS`, local time = UTC
    shifted by the stored offset) and `OffsetTimeOriginal` (`±HH:MM`).
  - An undated capture gets no APP1 at all.
  - PSRAM cost is 0 and time cost is one extra `fwrite` of ~106 B.
  - Preview generation keeps decoding the held, unmodified frame buffer, so
    fast-photo-preview behaviour and latency are unchanged.
- **`taken_at` source.** The firmware calls `time()` immediately after `camera::capture()`
  returns. That single value feeds the EXIF, the `POST /capture` result (a new atomic next
  to `s_lastCaptureId`) and the preview cache slot.
- **`taken_at` in the paginated `GET /photos` listing: read back from the file.** No
  sidecar file or NVS index. The file is the single source of truth, so the listing, the
  header and the EXIF agree by construction, and release/reconcile/USB-MSC need no extra
  bookkeeping.
  - `photoStore::listIds` already opens every entry (`openNextFile`). When an entry would
    enter the page, the walk reads its first 256 B from the already-open handle and parses
    the APP1 with a pure segment walker (same approach as `previewStore::jpegDimensions`).
    That is one sector read and no extra FAT lookup.
  - The walk carries one more `uint32_t[64]` (256 B) next to `ids`/`sizes`, with 0 meaning
    absent.
  - Photos from before this feature, or undated ones, have no APP1, so `taken_at` is
    omitted.
  - Rejected alternatives:
    - FAT mtime: 2-second resolution, so it cannot match the EXIF to the second.
    - Sidecar file or NVS: a second store to keep consistent across release, reconcile and
      USB-MSC.
- **`X-Photo-Taken-At`.** Present on 200 **and 304** at both detail levels whenever it is
  known.
  - Full: parse the first 256 B of the already-open file (SD lock already held there),
    then seek back to 0.
  - Preview tier 1: `takenAt` stored in the PSRAM slot at `generate()`.
  - Preview tier 2: `persist()` writes the same APP1 into the thumb file, and
    `acquireFromStorage()` parses it.
  - Preview tier 3: falls back to full, as above.
- **`Access-Control-Expose-Headers`.** `X-Photo-Size` **is** exposed today
  (`lib/HttpServer/HttpServer.cpp:964`, `"X-Photo-Size, ETag"`). It becomes
  `"X-Photo-Size, X-Photo-Taken-At, ETag"` in the same `DefaultHeaders` line, so it also
  covers the 304.
- **`POST /clock` bodiless.** Same shape as `POST /bluetooth`
  (`lib/HttpServer/HttpServer.cpp:662`): `hasParam("utc")`/`("utc_offset")` on the query.
  POST is already in the CORS middleware's methods, and with no body there is no preflight.
  The query value is strict decimal: `utc` is unsigned, `utc_offset` has an optional `-`.
  The value 400 → `Error`.
- **BLE `SET_CLOCK:` / `GET_CLOCK`** are added to `BleCommandParser`. They follow the
  `SET_CAM:` shape: a malformed one is UNKNOWN and gets no notify. Value validation uses
  the same pure codec as HTTP, so the two transports cannot disagree on what is plausible.
  `CLOCK:` goes out through `eventBus::publish`, like `CAM:`, so it also reaches SSE.
- **Wokwi build.** Nothing is POC-only except the PCF code path, which already has non-POC
  stubs (`lib/PocHardware/PocHardware.cpp:153-167`, plus a `writeRtc` stub). Wokwi uses
  `settimeofday` + `RTC_DATA_ATTR` like the dev board. Wokwi cannot drive BLE or reach
  HTTP, so its E2E coverage is the undated path (§6). The set/get path is bleak-marked
  hardware E2E.
- **Memory / power budget.**
  - RAM: under 400 B of new static/stack, 0 B PSRAM.
  - Flash: a few KB of code.
  - Boot cost on the POC: one I2C read (~1 ms).
  - No new wake source and no change to deep-sleep current.
- **Security.** No secrets involved.
- **Rebase note.** The main checkout carries uncommitted CAM_PWDN work in
  `lib/PocHardware` and `lib/CameraHandler/CameraReal.cpp`. This feature adds `writeRtc`
  to `lib/PocHardware`, so expect a rebase there.

## 2. Active Objections

None.

## 3. Resolved Objections

- Field: `ClockState.utc`, `setClock` query `utc`, `PhotoIndexEntry.taken_at`,
  `CaptureResult.taken_at`, BLE `SET_CLOCK:<utc>` range.
  Issue: The contract maximum `4102444799` (2099-12-31Z) exceeded the firmware toolchain's
  32-bit signed `time_t` (wraps at 2038-01-19T03:14:07Z). A value above 2^31-1 would have
  been accepted and then wrapped to a nonsense date inside libc.
  Proposal: Lower every maximum to `2145916799` (2037-12-31T23:59:59Z).
  Location: `contracts/http/openapi.yaml`, `contracts/ble/gatt-profile.yaml`.
  Resolution (round 2, accepted by the human): verified in `git diff main -- contracts/`.
  All four HTTP maxima and the `/clock` `utc` description ("2038-01-01T00:00:00Z on are
  implausible") now use `2145916799`. The BLE `SET_CLOCK` range reads
  `1704067200..2145916799 (2024-01-01Z .. 2037-12-31Z)`. No `4102444799` remains in
  `contracts/http` or `contracts/ble`. `feature.md` Data Schema states the 2024-2037
  range. Also noted from the UI side: undated photos get no marker and keep the app's
  existing fallback date, which has no firmware impact.

## 4. Implementation Plan

Design rationale is in §1.1. This section is the executable plan. Item numbers match the
§5 commits.

### 4.0 Files / modules

| File | Change |
|---|---|
| `esp32-s3/lib/WallClock/ClockCodec.{h,cpp}` (new) | PURE, host-testable: range validation, strict decimal parse, `SET_CLOCK` argument split, `CLOCK:` csv, `ClockState` fields, civil-date conversion, EXIF APP1 build and parse. No Arduino time or I/O. |
| `esp32-s3/lib/WallClock/WallClock.{h,cpp}` (new) | Device side: `RTC_DATA_ATTR` state, `settimeofday`/`time`, NVS offset, boot seeding, deferred RTC/NVS persistence. |
| `esp32-s3/lib/PocHardware/PocHardware.{h,cpp}` | Add `writeRtc(const DateTime&)` + non-POC stub. Rebase point vs. the CAM_PWDN WIP. |
| `esp32-s3/lib/BleConnectivity/BleCommandParser.{h,cpp}` | `GET_CLOCK`, `SET_CLOCK` command types. |
| `esp32-s3/src/CommandSurface.cpp` | `GET_CLOCK`/`SET_CLOCK` arms → `eventBus::publish("CLOCK:"+csv)`. |
| `esp32-s3/lib/EventBus/EventBus.{h,cpp}` | `publishClock(const String& csv)` (same shape as `publishCameraSettings`). |
| `esp32-s3/lib/Storage/Storage.{h,cpp}` | `saveFileParts(path, const Part* parts, size_t n)` gather write. `saveFile` becomes a one-part wrapper. |
| `esp32-s3/src/CaptureService.{h,cpp}` | Drop the capture-time RTC read. Stamp `time()` after `camera::capture()`, build APP1, gather-write, publish `lastTakenAt()`. Pass `takenAt` to the preview. |
| `esp32-s3/lib/PreviewStore/PreviewStore.{h,cpp}` | `generate(id, jpeg, len, takenAt)`. `takenAt` in `Handle` and slot. `persist()` writes the APP1 into the thumb. `acquireFromStorage()` parses it back. |
| `esp32-s3/lib/PhotoStore/PhotoStore.{h,cpp}` | `listIds(..., uint32_t* outTakenAt, ...)`: read the first 256 B of an entry that enters the page and parse the APP1. |
| `esp32-s3/lib/HttpServer/HttpServer.{h,cpp}` | `GET /clock`, `POST /clock`. `taken_at` in the listing and in `CaptureResult`. `X-Photo-Taken-At` on 200/304 at both tiers. Expose-Headers. |
| `esp32-s3/src/main.cpp` | `wallClock::initAtBoot()` after the POC I2C init, before `camera::init()`. `wallClock::tick()` in `loop()`. |
| `esp32-s3/src/PowerSession.cpp` | `wallClock::flush()` in `shutdownRadiosAndDeepSleep()` right after `capture::waitForIdle()`. |
| `esp32-s3/include/Config.h` | Clock constants (below). |
| `esp32-s3/tests/unit/test_clock_codec/` (new) | Unity tests for the codec. |

### 4.1 Constants (`include/Config.h`)

```cpp
constexpr uint32_t CLOCK_UTC_MIN = 1704067200;   // 2024-01-01T00:00:00Z
constexpr uint32_t CLOCK_UTC_MAX = 2145916799;   // 2037-12-31T23:59:59Z (32-bit time_t)
constexpr int16_t  CLOCK_OFFSET_MIN = -720;
constexpr int16_t  CLOCK_OFFSET_MAX = 840;
constexpr int16_t  CLOCK_OFFSET_STEP = 15;
constexpr char     CLOCK_NVS_NAMESPACE[] = "clock";
constexpr char     CLOCK_NVS_KEY_OFFSET[] = "off";   // int16, presence == "set by an app"
constexpr size_t   CLOCK_CSV_BUF_SIZE = 48;          // "set=1,utc=2145916799,utc_offset=-720"
constexpr size_t   EXIF_APP1_MAX = 128;              // actual 106 B
constexpr size_t   EXIF_SCAN_BYTES = 256;            // read-back window
constexpr char     HTTP_HEADER_PHOTO_TAKEN_AT[] = "X-Photo-Taken-At";
```

### 4.2 ClockCodec (pure; item 1)

The codec uses `uint32_t` for instants and `int16_t` for offsets. `0` means "no instant"
everywhere, which can never collide with a real value because `CLOCK_UTC_MIN > 0`.

- `bool validUtc(uint32_t)` and `bool validOffset(int32_t)`: `validOffset` checks the
  range and `% 15 == 0`.
- `bool parseUtc(const char* s, uint32_t& out)`: 1-10 ASCII digits only, no sign and no
  whitespace. Accumulate in `uint64_t` to catch overflow, then call `validUtc`.
- `bool parseOffset(const char* s, int16_t& out)`: optional leading `+` or `-`, then 1-3
  digits, then `validOffset`.
- `bool parseSetClockArgs(const char* remainder, uint32_t& utc, int16_t& off)`: split on
  the FIRST `,`. Both fields must be non-empty, and the second goes through `parseOffset`,
  so a trailing extra `,x` fails.
- `size_t formatClockCsv(bool known, uint32_t utc, int16_t off, char* buf, size_t n)`:
  returns `"set=1,utc=<u>,utc_offset=<o>"` or `"set=0"`. Returns 0 if the result does not
  fit (never truncate).
- Civil-date conversion uses Howard Hinnant's `days_from_civil` / `civil_from_days` on
  `int32_t` days:
  - `void toCivil(uint32_t epoch, Civil&)` and `uint32_t fromCivil(const Civil&)`.
  - `Civil` is `{year, month, day, hour, minute, second, weekday}`.
  - No libc, so host and device results are identical.
- `size_t buildExifApp1(uint32_t utc, int16_t off, uint8_t* out, size_t n)` writes the
  segment, big-endian (`MM`). Offsets below are relative to the TIFF header (T+):
  - `FFE1 <len16>` then `"Exif\0\0"`.
  - TIFF header `4D4D 002A 00000008`.
  - IFD0 @T+8: 1 entry, `8769 LONG 1 → 26`, next IFD 0.
  - ExifIFD @T+26: 3 entries.
    - `9000 UNDEFINED 4 "0231"` (inline).
    - `9003 ASCII 20 → T+68` (`DateTimeOriginal`).
    - `9011 ASCII 7 → T+88` (`OffsetTimeOriginal`).
    - Next IFD 0.
  - Data area: `DateTimeOriginal` local time, which is `toCivil(utc + off*60)` printed as
    `YYYY:MM:DD HH:MM:SS\0`, then `±HH:MM\0` plus 1 pad byte.
  - The function returns the total byte count (106).
- `bool findExifTakenAt(const uint8_t* buf, size_t len, uint32_t& outUtc)`:
  - Walks the markers from SOI. It skips APPn/other segments by their length and stops at
    SOS/SOF, at a truncated segment, or at `len`.
  - On APP1 `"Exif\0\0"` it parses the TIFF generically: honours `II`/`MM`, follows
    `8769`, finds `9003` and `9011`, bounds-checks every offset against `len`.
  - It parses both strings strictly and returns
    `fromCivil(local) - off*60`, and only if the result passes `validUtc`.
  - A missing tag, a malformed field or an out-of-range result returns false (absent).
    No partial results.
- `size_t exifInsertOffset(const uint8_t* jpeg, size_t len)`: returns 2 after SOI, or
  `4 + app0Len` if `FF E0` follows SOI. Returns 0 if the buffer does not start with
  `FF D8`, in which case the caller writes without EXIF.

### 4.3 PocHardware `writeRtc` (item 2)

- `bool writeRtc(const DateTime& v, uint8_t weekday)` takes `v.year` in 2000..2099.
- It packs `toBcd` seconds (bit7 = 0 clears OS), minutes, 24-h hours, day, weekday, month
  and year-2000 into `raw[7]`.
- One `Wire.beginTransmission(0x51); write(0x04); write(raw,7); endTransmission()` sends
  them as a single transaction.
- It then calls `readRtc(check)` and returns true only if that succeeds (VL clear) and
  `check` matches `v` to within 1 s.
- Control_1/Control_2 are not touched.
- The non-POC stub returns false.

### 4.4 WallClock (device; item 3)

```cpp
namespace wallClock {
struct State { bool known; uint32_t utc; int16_t offset; };
void initAtBoot();                 // setup(), single-threaded
State now();                       // any task; reads time() + RTC-memory block
bool set(uint32_t utc, int16_t offset);  // any task; cheap, no I/O; false = invalid
void tick();                       // loop(): perform the deferred RTC + NVS writes
void flush();                      // shutdown path: tick() synchronously
}
```

- **State.** `RTC_DATA_ATTR struct { uint32_t magic; bool known; int16_t offset; } s_rtc`.
  `magic` (`0xC10C0001`) guards against garbage RTC memory: on mismatch, zero the block.
  `std::atomic<bool> s_persistPending` and `std::atomic<int16_t> s_pendingOffset`.
- **`initAtBoot()`.**
  1. Validate `magic`.
  2. Read the NVS offset (one `Preferences` read, read-only open).
  3. POC only (`BOARD_WAVESHARE_POC`) calls `pocHardware::readRtc(dt)`:
     - **ok, NVS offset present, and `validUtc(fromCivil(dt))`**: `settimeofday`, set
       `known = true`, `offset = nvs`, log `[CLOCK] seeded from RTC <iso>Z`.
     - **ok, but no NVS offset**: `known = false`, log
       `[CLOCK] RTC time not set by an app — unknown`.
     - **VL set**: reading the raw seconds register's bit 7 needs a `readRtcStatus` enum,
       so `readRtc` is extended to return `RtcRead::{Ok, Stopped, BusError, Invalid}`.
       Stopped or Invalid set `known = false` and log `[CLOCK] RTC oscillator stopped —
       unknown`.
     - **BusError**: keep `s_rtc.known` if it is set and `validUtc(time())`. Otherwise
       unknown.
  4. Non-POC: `known = s_rtc.known && validUtc(time())`, keeping the time that was
     retained across deep sleep.
  5. Log `[CLOCK] known <iso>Z offset <o>` or `[CLOCK] unknown at boot`.
- **`now()`** returns `{known && validUtc(t), t, offset}` with `t = (uint32_t)time(nullptr)`.
  If `known` is set but the time is implausible, it reports unknown (defensive).
- **`set()`**:
  1. Validate through the codec, and return false if it fails (nothing changes).
  2. Call `settimeofday({utc, 0})`.
  3. Set `s_rtc.offset = off`, then `s_rtc.known = true`.
  4. Set `s_pendingOffset = off` and `s_persistPending = true`.
  5. Log `[CLOCK] set <utc> offset <o>`.

  It is safe from the NimBLE host task and the AsyncTCP task: no I/O, no blocking, a few
  hundred bytes of stack.
- **`tick()`** runs only if `s_persistPending.exchange(false)`:
  - It writes the NVS offset only if it differs from the cached NVS value.
  - POC: `writeRtc(toCivil(time()))`. On failure, log `[CLOCK] RTC write failed` at
    WARNING. Runtime time stays valid. Retry is not looped; the next set or connection
    retries.
  - It never blocks for more than about 2 ms of I2C plus one NVS commit.
- **`flush()` = `tick()`**, called from `shutdownRadiosAndDeepSleep()`. On Wokwi, `loop()`
  is compiled out, but Wokwi can never receive a set (no BLE, no HTTP). The simulated
  sleep path calls `flush()` too, for symmetry.

### 4.5 BLE surface (item 4)

- Parser:
  - `input == "GET_CLOCK"` → `GET_CLOCK`.
  - `startsWith("SET_CLOCK:")` → `SET_CLOCK` with `value = remainder`, only if the
    remainder is non-empty and contains `,`. Anything else is `UNKNOWN`: a WARNING log and
    no notify.
- `CommandSurface` arms:
  - `GET_CLOCK` → `notifyClock()`.
  - `SET_CLOCK` → `parseSetClockArgs(value)`. If that and `wallClock::set()` both succeed,
    `notifyClock()`. Otherwise log `SET_CLOCK rejected: <value>` at WARNING and stay
    silent.
  - `notifyClock()`: a `char csv[CLOCK_CSV_BUF_SIZE]` on the stack, `formatClockCsv`, then
    `eventBus::publishClock(csv)` → `"CLOCK:" + csv` (BLE Status, plus SSE as `CAM:` does).
- Both arms go through `handleBleCommand`, so the activity callback already reset the idle
  timer and drove the yellow flash.
- Host-task stack use stays below 200 B over the existing frame.

### 4.6 Capture, EXIF and storage (item 5)

- `storage::saveFileParts(path, parts, n)`:
  - Sums the lengths and checks them against `MAX_JPEG_SIZE + EXIF_APP1_MAX`.
  - Uses the same suspended/mounted/lock/open-truncate path as `saveFile`.
  - Issues one `write` per part and fails on any short write, removing the partial file
    exactly as `saveFile` does today.
- In `capturePhotoToStorage`:
  - Delete the `#if BOARD_WAVESHARE_POC` RTC block (`:71-80`).
  - After `camera::capture()` succeeds, call `const wallClock::State c = wallClock::now()`
    and `uint32_t takenAt = c.known ? c.utc : 0`.
  - If `takenAt` is set and `ins = exifInsertOffset(data, len)` is non-zero:
    - Build `uint8_t app1[EXIF_APP1_MAX]` on the stack (12 KB task stack).
    - Write the parts `{data, ins}`, `{app1, n}`, `{data + ins, len - ins}`.
  - Otherwise save as today.
  - Log `[SAVED] <file> (<bytes> bytes, taken_at <utc>)` or `(…, undated)`, plus one
    `[EXIF] DateTimeOriginal <local> <±HH:MM>` line when stamped.
- Publish `s_lastCaptureTakenAt` (`std::atomic<uint32_t>`) beside `s_lastCaptureId`,
  before the `completedAttempts` bump. Add `capture::lastTakenAt()`. The
  `CaptureResultProbe` signature becomes `bool(*)(bool& ok, uint32_t& id, uint32_t& takenAt)`.
- `PendingPreview` gains `takenAt` and is passed to `previewStore::generate`.
- Cost: 0 B PSRAM, ~106 B stack, one extra `fwrite`. The frame buffer is untouched, so
  the preview decode is unchanged.

### 4.7 Preview tiers (item 6)

- `Handle.takenAt` and the slot's `takenAt` are set in `generate()`.
- `persist()` writes the thumb via `saveFileParts`, with the same APP1 inserted at
  `exifInsertOffset(thumb)` when `takenAt` is set. The APP1 is rebuilt from
  `(takenAt, wallClock::now().offset)`. It is the same offset value as the photo's,
  because both run back to back on the Core-1 task. To guarantee byte-for-byte identical
  fields, `PendingPreview` also carries the offset.
- `acquireFromStorage()`: after loading the thumb into the slot, call
  `findExifTakenAt(slot, min(len, EXIF_SCAN_BYTES))` to get `takenAt`, or 0.

### 4.8 Listing read-back (item 7)

- `listIds(after, before, outIds, outSizes, outTakenAt, max, outCount)` adds a nullable
  `outTakenAt`.
- Inside the walk, when `pos < max`, read once: `uint8_t head[EXIF_SCAN_BYTES]` (a
  `static` buffer, since this runs on loopTask only, under the SD lock), then
  `entry.read(head, sizeof head)` and `findExifTakenAt`. The value is shifted alongside
  ids and sizes in the insertion sort.
- The cost is one sector read per page candidate on an already-open handle, with no extra
  FAT lookup.

### 4.9 HTTP surface (item 8)

- **`GET /clock`** → `sendClockState(request, wallClock::now())`:
  - Known: `{"set":true,"utc":u,"utc_offset":o}`.
  - Unknown: `{"set":false}`.
  - Built with ArduinoJson and sent as `200 application/json`.
- **`POST /clock`**:
  - Both `hasParam` checks must pass (query only, not body), followed by
    `parseUtc`/`parseOffset` on the raw values and `wallClock::set`.
  - Success → `sendClockState` 200.
  - Failure → `sendError(request, 400, "INVALID_CLOCK")`, with the clock unchanged.
  - Both routes call `noteActivity()`.
  - The handler runs on the AsyncTCP task and does no I/O (persistence is deferred).
- **Route registration.** `s_server.on("/clock", HTTP_GET, …)` and
  `s_server.on("/clock", HTTP_POST, …)`.
- **CORS.** Methods are unchanged: POST is already allowed, and a bodiless request needs
  no preflight.
- **Listing.** `entry["taken_at"] = takenAt[i]` only when it is non-zero, so the key is
  absent rather than 0.
- **`POST /capture` result.** `out["taken_at"]` only when non-zero.
- **`X-Photo-Taken-At`.** A helper `addTakenAt(response, takenAt)` adds a decimal string
  when the value is non-zero, on all four responses (full 200/304, preview 200/304).
  - Full: under the existing SD lock, after `open`, `file->read(head, EXIF_SCAN_BYTES)`
    and `file->seek(0)`, then `findExifTakenAt`. The buffer is a 256 B
    `std::array<uint8_t,…>` on the AsyncTCP stack, which is 8 KB.
  - Preview: `handle.takenAt`.
- **Expose-Headers** becomes `"X-Photo-Size, X-Photo-Taken-At, ETag"`.

### 4.10 Boot / loop / sleep wiring (item 9)

- `setup()`: `wallClock::initAtBoot()` goes right after the
  `pocHardware::init()`/`releaseSdD3` block and before `storage::initSdLock()` and
  `camera::init()`. On non-POC it runs at the same place without I2C. The wake-path
  capture (`main.cpp:218`) therefore always sees the seeded clock.
- `loop()`: `wallClock::tick()` right after `capture::processPending()`, before the
  shutdown checks.
- `shutdownRadiosAndDeepSleep()`: `wallClock::flush()` right after
  `capture::waitForIdle()`, while the I2C bus and NVS are still up.

### 4.11 Data & memory

| Item | Where | Size |
|---|---|---|
| `s_rtc` | RTC slow memory | 8 B |
| pending flags | .bss | 4 B |
| APP1 build buffer | photo_capture stack | 128 B |
| listing head buffer | .bss (static) | 256 B |
| `takenAt[64]` | loopTask stack in `tick()` | 256 B |
| full-GET head buffer | AsyncTCP stack | 256 B |
| CLOCK csv | host/AsyncTCP stack | 48 B |
| Preview slot `takenAt` | per slot | 4 B × slots |

Nothing is allocated in PSRAM and there is no heap churn beyond the existing `String`
tokens.

### 4.12 Pins, power, security

- **Pins.** No new GPIO. The PCF85063A sits on the existing GPIO8 SDA / GPIO7 SCL, which
  are shared with SCCB on port 0 (see §1.1 for the concurrency analysis).
- **Power.** One I2C read at boot (~1 ms) on the POC, and a write only after a set. No
  wake source, so deep-sleep current is unchanged.
- **Security.** No secrets. The clock is unauthenticated, exactly like every other control
  route.

### 4.13 Tests (item 10)

`esp32-s3/tests/unit/test_clock_codec/test_clock_codec.cpp`, Unity, runs in every env
because the codec is pure.

- **Bounds.** `validUtc` at 1704067199/1704067200/2145916799/2145916800. `validOffset` at
  -735/-720/0/840/855/61/330.
- **`parseUtc`.** Rejects `""`, `"-1"`, `"+1704067200"`, `" 1704067200"`, `"17040672a0"`,
  11 digits and `"4294967296"`.
- **`parseOffset`.** Accepts `"+60"`, `"60"`, `"-300"`. Rejects `"--60"`, `"6 0"`,
  `"1000"`.
- **`parseSetClockArgs`.** Rejects missing fields, an extra field and an empty field.
- **`formatClockCsv`.** Known/unknown output and the buffer-too-small → 0 case.
- **Civil conversion.** Known vectors: 1704067200 → 2024-01-01 00:00:00 Mon,
  1709208000 → 2024-02-29 12:00:00, 2145916799 → 2037-12-31 23:59:59. Round-trip at
  offsets -720/0/+840 across a year boundary.
- **APP1 round trip.** `buildExifApp1` → `findExifTakenAt` returns the same utc for the
  offsets above. Golden bytes for `utc=1765625400, off=60` check
  `"2025:12:13 12:30:00"` and `"+01:00"`.
- **Parse robustness.** Truncated buffers at every length, a wrong `8769` offset, `II`
  byte order, a missing `9011` (→ absent), and a JPEG with no APP1 (→ absent).
- **Insert offset.** `exifInsertOffset` on the mock JPEG (APP0) gives 20. A bare SOI gives
  2. A non-JPEG gives 0.

Gates: `./test.sh unit`, then `./test.sh lint`, then `./test.sh all`, recorded as
`tested:` lines in `negotiation.log`. Also run `./build.sh --platform poc` and
`./build.sh --platform wokwi`. `clang-format -i` goes over every touched C++ file.

## 5. Commit Plan

1. `feat(esp32): add pure clock and EXIF codec`: `lib/WallClock/ClockCodec` with range
   checks, strict parsing, `CLOCK:` csv, civil conversion, APP1 build/parse, insert offset,
   and the `Config.h` constants.
2. `test(esp32): cover clock codec and EXIF round trip`:
   `tests/unit/test_clock_codec/` per §4.13.
3. `feat(esp32): write the PCF85063A and clear OS`: `pocHardware::writeRtc` with read-back
   verification, `readRtc` returning a `RtcRead` status, and non-POC stubs.
4. `feat(esp32): keep wall-clock time across sleep`: the `lib/WallClock` device module
   (RTC-memory state, settimeofday, NVS offset, boot seeding, deferred persistence) wired
   into `setup()`, `loop()` and the deep-sleep path.
5. `feat(ble): add GET_CLOCK and SET_CLOCK opcodes`: parser types, `CommandSurface` arms
   with silent rejection, and `eventBus::publishClock`.
6. `feat(esp32): stamp captures with EXIF date`: `storage::saveFileParts`, the
   capture-time stamp replacing the RTC read, the APP1 gather-write, and the
   `lastTakenAt` atomic with the extended probe.
7. `feat(esp32): carry capture time in previews`: `takenAt` in preview slots and handles,
   APP1 in persisted thumbs, parse on tier-2 load.
8. `feat(esp32): report taken_at in photo listing`: `photoStore::listIds` reads the APP1
   from page candidates and returns `outTakenAt`.
9. `feat(http): add /clock and photo capture times`: `GET`/`POST /clock`, `taken_at` in
   the listing and the capture result, `X-Photo-Taken-At` on 200/304 at both tiers, and
   Expose-Headers.
10. `test(esp32): add clock E2E scenarios`: the §6 Wokwi and bleak tests under
    `esp32-s3/tests/e2e/`.

After item 10, run `./test.sh all`, plus the `poc` and `wokwi` builds, and record the
results as `tested:` lines in `negotiation.log`.

## 6. E2E Test Plan

Wokwi has no BLE central and no reachable HTTP, so the simulated tests cover the undated
path and robustness. Tests that set the clock are `bleak`-marked (real board on
`/dev/ttyACM*|ttyUSB*`, `device_http_ip` fixture like `test_preview_route_accepts_size.py`).

### 01_system_ready/test_clock_unknown_at_cold_boot.py
- **User Story**: A board that has never been given the time reports it as unknown, not as a default date.
- **Steps**: (Wokwi) wait-serial "Setup complete".
- **Assertions**: `[CLOCK] unknown at boot` in serial; no `[CLOCK] seeded` line.

### 02_nominal_capture/test_undated_capture_has_no_exif.py
- **User Story**: A photo taken while the time is unknown carries no date.
- **Steps**: (Wokwi) wait-serial "Setup complete" → press btn1 200 ms → wait-serial `[SAVED]`.
- **Assertions**: `[SAVED]` line logged with `undated`; no `[EXIF]` line; no crash.

### 02_nominal_capture/test_ble_set_clock_round_trip.py (bleak)
- **User Story**: The phone sets the time over Bluetooth on connection and can read it back.
- **Steps**: connect, subscribe Status → write `SET_CLOCK:<now>,60` → wait `CLOCK:` → write `GET_CLOCK` → wait `CLOCK:`.
- **Assertions**: both replies `set=1`, `utc` within ±2 s of host time, `utc_offset=60`.

### 02_nominal_capture/test_http_set_clock_round_trip.py (bleak)
- **User Story**: The phone (and the web app) sets the time over Wi-Fi with no preflight.
- **Steps**: `POST /clock?utc=<now>&utc_offset=-300` (no body) → `GET /clock`.
- **Assertions**: 200 `ClockState` `set:true`, `utc_offset:-300`, `utc` ±2 s; the POST response carries `Access-Control-Allow-Origin`.

### 02_nominal_capture/test_dated_capture_agrees_everywhere.py (bleak)
- **User Story**: A photo taken after a set is dated identically in the file, the list and the header.
- **Steps**: set clock (offset 60) → `POST /capture` → `GET /photos?limit=1` → `GET /photos/{id}` and `?size=preview`.
- **Assertions**: `CaptureResult.taken_at` == list `taken_at` == `X-Photo-Taken-At` (both sizes, also on the 304); the JPEG's EXIF `DateTimeOriginal` − `OffsetTimeOriginal` == `taken_at`; `Access-Control-Expose-Headers` names `X-Photo-Taken-At`.

### 03_robustness_and_limits/test_set_clock_rejected.py (bleak)
- **User Story**: An implausible time or offset is refused and the clock is left as it was.
- **Steps**: set a valid time → `SET_CLOCK:1600000000,60`, `SET_CLOCK:<now>,61`, `SET_CLOCK:<now>`, `SET_CLOCK:abc,0` → `GET_CLOCK`; HTTP `POST /clock` with each bad pair.
- **Assertions**: no `CLOCK:` notify for any bad write; HTTP 400 `Error`; final `GET_CLOCK` still shows the valid time.

### 03_robustness_and_limits/test_clock_survives_deep_sleep.py (bleak)
- **User Story**: Time survives sleep on every board.
- **Steps**: set clock → `SLEEP` → wake with button (bench) → reconnect without setting → `GET_CLOCK`.
- **Assertions**: `set=1`, `utc` within the bench-measured drift budget of host time.

### 03_robustness_and_limits/test_poc_rtc_survives_power_off.py (bleak, POC only, manual power cycle)
- **User Story**: On the battery-backed board, a photo taken after a full power-off is dated before any reconnection.
- **Steps**: set clock → power off/on (operator) → button capture → connect, `GET /photos?limit=1`.
- **Assertions**: `[CLOCK] seeded from RTC` in serial; `taken_at` present and within ±2 s of the host time at the shutter.

### 02_nominal_capture/test_capture_latency_unchanged.py (existing — must stay green)
- The APP1 gather-write must not regress `[SAVED]` timing.

## 7. Examples

There is no `esp32-s3/examples/` directory in the repo, so these entries point at existing
code that the implementation follows.

- **RTC read with VL handling and I2C helpers.** `esp32-s3/lib/PocHardware/PocHardware.cpp:29-53`
  has the register helpers and `:115-139` has `readRtc`. `writeRtc` mirrors it. Non-POC
  stubs are at `:153-167`.
- **Shared bus wiring.** `esp32-s3/include/Config.h:47-55` (`I2C_SCL=7`, `I2C_SDA=8`,
  `PCF85063A_ADDRESS=0x51`) and `esp32-s3/lib/CameraHandler/CameraReal.cpp:16-19,646-650`
  (SCCB on the pre-initialised port 0).
- **Current capture-time RTC read, to be replaced.** `esp32-s3/src/CaptureService.cpp:71-80`.
  The capture → save → commit → hold-for-preview flow is at `:70-170`. The result atomics
  pattern (`s_lastCaptureId`) is at `:47-48,207-213`.
- **Opcode parse shape and silent rejection.** `esp32-s3/lib/BleConnectivity/BleCommandParser.cpp:62-75`
  (`SET_CAM:`) and `esp32-s3/src/CommandSurface.cpp:25-38,162-184` (`GET_CAM`/`SET_CAM`
  handler, `notifyCameraSettings`).
- **Pure, host-tested csv codec, the model for the clock codec.**
  `esp32-s3/lib/CameraHandler/CameraSettingsCodec.cpp` and
  `esp32-s3/tests/unit/test_camera_settings/`.
- **Bodiless POST route.** `handlePostBluetooth`, `esp32-s3/lib/HttpServer/HttpServer.cpp:656-700`.
  The CORS middleware and Expose-Headers are at `:955-964`.
- **Photo GET headers (200/304, both tiers).** `esp32-s3/lib/HttpServer/HttpServer.cpp:340-390`
  (preview) and `:440-495` (full).
- **Listing walk to extend with `taken_at`.** `esp32-s3/lib/PhotoStore/PhotoStore.cpp:185-243`
  and the JSON build in `esp32-s3/lib/HttpServer/HttpServer.cpp:1078-1112`.
- **JPEG segment walker to mirror for APP1 parse.** `previewStore::jpegDimensions`,
  declared at `esp32-s3/lib/PreviewStore/PreviewStore.h:38-42`.
- **SD write to extend with a gather variant.** `storage::saveFile`, `esp32-s3/lib/Storage/Storage.cpp:201`.
- **NVS pattern.** `esp32-s3/lib/PhotoStore/PhotoStore.cpp:44-60` and
  `esp32-s3/lib/CameraHandler/CameraReal.cpp:516-550`.
- **RTC memory across deep sleep.** `RTC_DATA_ATTR operationalBootCount`, `esp32-s3/src/main.cpp:24`.
- **Boot order, where seeding slots in.** `esp32-s3/src/main.cpp:61-75` (POC I2C init),
  `:102` (`camera::init`) and `:218` (wake capture).
- **Mock JPEG with APP0/JFIF, which exercises the after-APP0 insertion.**
  `esp32-s3/lib/CameraHandler/CameraMock.cpp:14-38`.
