---
spec: esp32
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

Feasible, with one constraint that shapes the whole design and forces the feature to be
**off by default at build time**.

TinyUSB device classes require the ESP32-S3's USB-OTG stack (`ARDUINO_USB_MODE=0`), but the
board definition `esp32-s3-devkitc-1.json` hard-codes `-DARDUINO_USB_MODE=1` (USB-Serial-JTAG).
Flipping it re-binds `Serial` from `HWCDC` to `USBCDC` (`USBCDC.h:141`), which changes how
`log.sh`, `deploy.sh` port detection, the `BLE_WINDOW` serial bench hook (`src/main.cpp`
`handleSerialBenchWake()`) and every serial-assertion E2E test reach the device. Making that
the default would silently destabilise the existing hardware test rig, so USB MSC is gated
behind a `USB_MSC=1` environment variable following the `NO_SLEEP` precedent
(`scripts/no_sleep_flag.py`). Default `realhw`, `realhw_ov3660` and `wokwi` builds are
unaffected.

The substantive engineering risk is **not** MSC itself but exclusive ownership of the SD bus.
Four consumers would otherwise contend: the Core-1 `photo_capture` task, the HTTP handlers on
`loopTask`, the `log_flush` task — today serialised by the recursive mutex in
`lib/Storage/Storage.cpp:26` — and now USB MSC doing **raw sector I/O** from the TinyUSB task.
Raw sectors and a mounted FAT VFS cannot coexist on one card: the VFS caches FAT and directory
sectors, so a host write behind its back corrupts the filesystem. The design is therefore
ownership handover, not a fourth mutex participant.

Two secondary risks, both mitigated below rather than eliminated:
- A cable yanked while the host holds dirty FAT cache is corruption the device cannot prevent.
- Deep-sleeping while the host has the volume mounted is the most likely corruption path we
  *can* control, so MSC activity suppresses the idle-timeout sleep.

Memory cost is ~4.6 KB (one DMA bounce buffer plus a card descriptor), far inside the ≤512 KB
per-feature budget. No new GPIO. No contract change.

## 2. Active Objections

None. The `ARDUINO_USB_MODE` constraint was resolved by scoping (build toggle) rather than by
changing `feature.md`, and the "capture is refused while shared" behaviour was already written
into `feature.md` §2 Behavior.

## 3. Resolved Objections

- Field: `feature.md` §2 Behavior — "the user can turn sharing off without unplugging"
  Issue: on arduino-esp32 2.0.17 the MSC interface descriptor is frozen at `USB.begin()`.
  `tinyusb_enable_interface()` hard-fails once `tinyusb_is_initialized`
  (`esp32-hal-tinyusb.c:661`), so a runtime disable cannot remove the USB interface.
  Proposal: implement the runtime toggle as a **media eject** — `mediaPresent(false)` +
  `USBMSC::end()`. `tud_msc_test_unit_ready_cb` returns `media_present` (`USBMSC.cpp:83`), so
  the host sees a card reader with no card and the drive disappears from the file manager.
  The USB device itself stays enumerated, which has the side benefit that the CDC serial
  console survives the toggle.
  Location: feature.md §2 Shared Contract / Behavior
  Status: resolved — `feature.md` describes the user-visible outcome ("turn sharing off"),
  which media-eject satisfies exactly. No contract wording change needed.

## 4. Implementation Plan

### 4.1 Files / modules

| Path | Change |
|---|---|
| `lib/USBMscManager/USBMscManager.h` | **new** — public API + compile-time guard |
| `lib/USBMscManager/USBMscManager.cpp` | **new** — ownership FSM, MSC callbacks, raw sector I/O |
| `lib/Storage/Storage.{h,cpp}` | extend: `unmount()`, `setSuspended()`, `isSuspended()` |
| `lib/Logger/Logger.h` | add `#define TAG_USB "USB"` |
| `include/Config.h` | add `USB_MSC_*` constants |
| `scripts/usb_msc_flag.py` | **new** — `USB_MSC=1` → build defines + unflag |
| `platformio.ini` | register the second `pre:` extra script |
| `deploy.sh` / `build.sh` | `--enable-usb-msc` flag (exports `USB_MSC=1`) |
| `src/main.cpp` | camera gate, `setup()` wiring, `loop()` pump, sleep suppression, serial toggle |
| `tests/unit/test_usb_msc/test_usb_msc.cpp` | **new** — Unity tests for the pure helpers |

### 4.2 Module shape

Namespace `usbMsc`, free functions, `#ifndef USB_MSC_MANAGER_H` guard — matching every other
module in `lib/` (the only class anywhere in `lib/` is the RAII `storage::SdLock`).

```cpp
namespace usbMsc {
enum class Owner : uint8_t { Sd, Msc };

bool begin();
void update();
void enable();
void disable();
void setMscAllowed(bool allowed);
bool isMscAllowed();
bool isHostConnected();
bool isMscActive();
Owner currentOwner();
void prepareForSleep();

using CameraGateFn = void (*)();
void setCameraGateCallbacks(CameraGateFn pause, CameraGateFn resume);

// Pure policy, always compiled — unit-testable with no USB hardware.
Owner decideOwner(bool hostPresent, bool allowed, bool sleepPending, Owner current);
struct TransferPlan { uint32_t startSector; uint32_t sectorCount; uint32_t byteOffset;
                      uint32_t byteCount; bool valid; };
TransferPlan planTransfer(uint32_t lba, uint32_t offset, uint32_t bufsize,
                          uint32_t sectorSize, uint32_t bufCapacity, uint32_t cardSectors);
}
```

`decideOwner()` and `planTransfer()` sit **outside** `#ifdef ENABLE_USB_MSC` so they compile
and are testable in the `wokwi` env; everything touching `USBMSC` / `sdmmc_host_*` is inside
it. This mirrors how `CameraReal.cpp` wraps its entire body in
`#if CAMERA_SENSOR != WOKWI_SIMULATION`. With the flag off every hardware entry point is a
no-op returning `false`, so `src/main.cpp` needs no `#ifdef` of its own.

The camera gate is injected as function pointers rather than an `extern`, for the reason
documented at `lib/HttpServer/HttpServer.h:20-24`: PlatformIO does not compile `src/` into
`pio test`, so an `extern` into `main.cpp` would fail to link every unit-test env.

**Compile-time safety net** in the header — the reason the env-var approach is safe despite
`build_unflags` being applied by the platform builder rather than by our script:

```cpp
#if defined(ENABLE_USB_MSC) && (!defined(ARDUINO_USB_MODE) || ARDUINO_USB_MODE != 0)
#error "ENABLE_USB_MSC requires ARDUINO_USB_MODE=0 — see esp32-s3/scripts/usb_msc_flag.py"
#endif
```

If the unflag ever fails to apply, the build stops loudly instead of producing a firmware in
which MSC silently never enumerates. The vendored example
`examples/arduino-esp32/libraries/USB/examples/USBMSC/USBMSC.ino` uses the same guard idiom.

### 4.3 Ownership state machine

```
        hostPresent && mscAllowed && !sleepPending
SdOwned ──────────────────────────────────────────► MscOwned
   ▲                                                    │
   └────────────────────────────────────────────────────┘
        !hostPresent || !mscAllowed || sleepPending
```

`decideOwner()` is a pure function of those three inputs plus the current owner; `update()` is
the only thing that acts on it, and it runs on `loopTask` (Core 0) from `loop()`. USB event
callbacks and MSC `onStartStop` run on the TinyUSB task and only set `volatile` flags — the
same rule the codebase already applies to NimBLE `onWrite` callbacks (`src/main.cpp:166-170`).

### 4.4 Execution flow

**`begin()`** — called from `setup()` before `startPhotoCaptureTask()`:
1. `heap_caps_malloc(cfg::USB_MSC_IO_BUF_SIZE, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` for the
   bounce buffer; bail out (returning `false`) if it fails.
2. Construct the file-static `USBMSC` object. Its constructor calls
   `tinyusb_enable_interface(USB_INTERFACE_MSC, TUD_MSC_DESC_LEN, ...)`, which must happen
   before `USB.begin()`.
3. `vendorID/productID/productRevision`, `onRead/onWrite/onStartStop`, `mediaPresent(false)`.
   Note: the installed core (2.0.17) has **no** `isWritable()` — the vendored example under
   `examples/` is from a newer core; do not copy that call.
4. `USB.onEvent(usbEventCallback)`, then `USB.begin()`.

**SD → MSC (`acquireForHost()`)**:
1. `s_pauseCameraFn()` — `main` latches capture-blocked and bounded-waits for the in-flight
   capture to finish, feeding `esp_task_wdt_reset()` in slices (same shape as the existing
   `waitForCaptureIdle()`). Never interrupts a write; this is `feature.md` §4's guarantee.
2. `logger::shutdown()` — stops the `log_flush` task and synchronously drains the ring to SD.
3. Take `storage::SdLock` briefly to drain any in-flight op, set `storage::setSuspended(true)`,
   release. The latch, not the mutex, is what enforces exclusivity from here on.
4. `storage::unmount()` → `SD_MMC.end()` (which runs `esp_vfs_fat_sdmmc_unmount()` and deinits
   the host).
5. `sdmmc_host_init()`; `sdmmc_host_init_slot(SDMMC_HOST_SLOT_1, &slot)` with
   `slot.width = 1`, `slot.clk/cmd/d0` from `cfg::SdMmcPins`; `sdmmc_card_init(&host, &s_card)`.
6. `msc.begin(s_card.csd.capacity, s_card.csd.sector_size)`, `msc.mediaPresent(true)`,
   `s_mscIoEnabled = true`.

Any failing step rolls back to `Sd` and leaves the camera working — a card that cannot be
handed over is logged, not presented to the host as an empty drive (`feature.md` §2).

**MSC → SD (`releaseToCamera()`)** — reverse order, and the ordering is the safety property:
1. `s_mscIoEnabled = false` **first**, so a callback arriving mid-teardown returns `-1`
   instead of touching a de-initialised host.
2. Bounded wait for `s_mscIoInFlight == 0` (`cfg::USB_MSC_IO_DRAIN_TIMEOUT_MS`).
3. `msc.mediaPresent(false)`, `msc.end()`.
4. `sdmmc_host_deinit()`.
5. `storage::setSuspended(false)`, `storage::ensureMounted()`.
6. `logger::start()`.
7. `s_resumeCameraFn()`.

**Raw sector I/O.** `onRead`/`onWrite` run on the TinyUSB task. They bump `s_mscIoInFlight`,
check `s_mscIoEnabled`, call `planTransfer()`, then bounce through the DMA buffer:
`sdmmc_read_sectors(&s_card, s_ioBuf, plan.startSector, plan.sectorCount)` + `memcpy` out, and
the read-modify-write equivalent for partial writes. Bouncing is not optional — TinyUSB's
buffer is not guaranteed DMA-capable or 4-byte aligned, and `sdmmc_*_sectors` requires both.
`CONFIG_TINYUSB_MSC_BUFSIZE` is 4096 in the `qio_opi` SDK, which sets the buffer size.

`onStartStop(power_condition, start, load_eject)`: when `load_eject && !start`, set
`s_hostEjected = true` so the next `update()` returns the card to the camera immediately.

### 4.5 Storage extension

`lib/Storage/Storage.cpp` already owns mounting, the retry ladder and the lock; only three
additions, no duplication:
- `bool unmount()` — takes `SdLock`, calls `SD_MMC.end()`, clears `s_mounted`.
- `void setSuspended(bool)` / `bool isSuspended()` — a latch checked at the top of
  `ensureMounted()`, `saveFile()` and `ensureDir()`.

The latch is load-bearing. `ensureMounted()` is called lazily from `capturePhotoToStorage()`
and from `GET /photos`, so without it a stray HTTP request would re-mount the FAT VFS while
USB owns the raw sectors — precisely the corruption this feature has to avoid.

### 4.6 Data & memory

| Item | Bytes | Where |
|---|---|---|
| MSC I/O bounce buffer | 4096 | internal DMA-capable heap, allocated once in `begin()` |
| `sdmmc_card_t s_card` | ~256 | `.bss` |
| `USBMSC` object + LUN entry | ~64 | `.bss` |
| FSM flags / callbacks | <32 | `.bss` |
| **Total** | **~4.5 KB** | vs the ≤512 KB per-feature budget |

TinyUSB itself adds ~10 KB of flash and one task; `esp32-hal-tinyusb.c.o` is already linked in
today's builds, so only the MSC class is new code. No PSRAM use — DMA descriptors must live in
internal RAM.

### 4.6b Where the serial console lives (bench-verified correction)

The first implementation set `ARDUINO_USB_CDC_ON_BOOT=1` alongside `ARDUINO_USB_MODE=0`, on
the assumption that the composite CDC+MSC device would keep the console alive. On this bench
that is wrong, and silently so.

This board is reached through a **CH343 USB-UART bridge** (`1a86:55d3` → `/dev/ttyACM0`), not
through the S3's native USB port. `ARDUINO_USB_CDC_ON_BOOT=1` re-binds `Serial` to `USBCDC`
(`USBCDC.h:141`), so every application log line moved onto the native connector — which had
no cable in it. The bridge still carried ESP-IDF's own UART0 logging (`log_d` from
`esp32-hal-tinyusb.c`, NimBLE), so the board looked *partly* alive rather than redirected,
which is the worst kind of failure to debug.

**Decision: `ARDUINO_USB_CDC_ON_BOOT` stays 0 by default.** `Serial` remains on UART0. This is
strictly better on a two-port board:
- `log.sh`, `deploy.sh` port detection, the `BLE_WINDOW` / `USB_MSC_ON` bench hooks and every
  serial-assertion E2E test keep working with no changes at all.
- Flashing keeps going over the bridge, so the "hold BOOT and tap RESET" recovery risk that
  §Risks warned about does not arise on this bench.
- The native port becomes a **clean MSC-only device**, which is what allows the E2E suite to
  hold the console open while the host has the drive mounted.

`USB_MSC_CDC=1` opts back into composite CDC+MSC for a board whose only connection is the
native port. Verified after the change: `USB MSC initialised (sharing allowed)`, camera init,
BLE advertising and the full JSON log stream all present on `/dev/ttyACM0`.

**Operational consequence**: sharing needs a **second cable**, from the board's native USB-C
port to the host. Without it the firmware correctly never takes the card (`s_hostPresent`
stays false) — the fail-safe direction, and exactly what the bench showed.

### 4.7 Pin configuration

**No new GPIO.** USB D+/D- are fixed at GPIO 19/20 by the SoC and are not part of any bus this
project drives — the camera bus, `SdMmcPins` (38/39/40), `ButtonPins` (0) and `RgbPins`
(47/48/21) are all clear of them. No VBUS divider is fitted, so host presence is derived from
TinyUSB events (`ARDUINO_USB_STARTED_EVENT` / `RESUME` → present, `SUSPEND` / `STOPPED` →
gone) rather than electrically. Consequence, accepted: a charge-only cable or a suspended host
is indistinguishable from unplug, in which case MSC simply never activates and the camera
keeps the card — the fail-safe direction.

The board's **native USB-C port** must be used (D+/D- on GPIO 19/20); a UART-bridge port
cannot enumerate a device class.

### 4.8 Config constants

Added to `include/Config.h` under `namespace cfg`, each with a prose justification per house
style: `USB_MSC_VENDOR_ID`, `USB_MSC_PRODUCT_ID`, `USB_MSC_PRODUCT_REV`, `USB_MSC_IO_BUF_SIZE`
(4096, tied to `CONFIG_TINYUSB_MSC_BUFSIZE`), `USB_MSC_SECTOR_SIZE` (512),
`USB_MSC_IO_DRAIN_TIMEOUT_MS` (3000), `USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS` (15000, matching the
existing `waitForCaptureIdle()` bound).

Note on `scripts/usb_msc_flag.py`: a `pre:` extra script runs *before* the platform builder
merges the board manifest, so `CPPDEFINES` does not exist yet at that point and cannot be
filtered there — verified empirically (`KeyError: 'CPPDEFINES'`). Removing the board's
`-DARDUINO_USB_MODE=1` therefore goes through `BUILD_UNFLAGS`, which the platform applies
later. Confirmed working: the compile line for `USBMscManager.cpp` carries
`-DARDUINO_USB_MODE=0 -DARDUINO_USB_CDC_ON_BOOT=1 -DENABLE_USB_MSC=1` with no `=1` variant.

### 4.9 `src/main.cpp` integration

- `static volatile bool s_captureBlocked`, checked at the top of `requestCapture()` → log and
  return `false`. `feature.md` §2 requires a refusal, not a silent drop.
- `pauseCameraForMsc()` / `resumeCameraAfterMsc()` — the injected gate; the pause reuses the
  existing bounded, watchdog-fed drain loop shape.
- `setup()`: `usbMsc::setCameraGateCallbacks(...)` then `usbMsc::begin()`, placed after
  `storage::initSdLock()` / `logger::setSdLockHooks(...)` and before `startPhotoCaptureTask()`.
- `loop()`: `usbMsc::update()` right after `rgbLed::tick()` — before `httpServer::handleClient()`
  so ownership settles before any handler can touch the card.
- Sleep: `usbMsc::isMscActive()` joins the existing `apBusy` idle-timeout suppression, and the
  deep-sleep paths call `usbMsc::prepareForSleep()` (disable + synchronous release) so the card
  is never yanked from a mounted host.
- Hot toggle: `handleSerialBenchWake()` already parses a `BLE_WINDOW` token off `Serial`;
  extend it with `USB_MSC_ON` / `USB_MSC_OFF`. This adds no BLE or HTTP surface and gives the
  E2E suite a scriptable toggle.

### 4.10 GATT / HTTP surface

**None.** `contracts/http/openapi.yaml` and `contracts/ble/gatt-profile.yaml` are unchanged.

### 4.11 Deferred scope

Called out rather than silently dropped:
- No HTTP/BLE reporting of "card shared with host". A `POST /capture` → 503 or a GATT status
  bit would change `/contracts`, which is normative and needs its own negotiation round.
  Capture currently fails through the existing `CaptureOutcome::Failed` path.
- No RGB LED state for sharing — `rgbLed`'s state machine belongs to a separate feature.
- No GPIO VBUS sense (see §4.7).

### 4.12 Tests

`tests/unit/test_usb_msc/test_usb_msc.cpp`, Unity, following the `tests/unit/test_rgb_led/`
shape. Runs on `-e wokwi` because it exercises only the always-compiled pure helpers:
- `decideOwner()` truth table: host present but not allowed → `Sd`; sleep pending while `Msc`
  → `Sd`; all conditions met → `Msc`; unchanged inputs → no oscillation.
- `planTransfer()`: aligned 512 and 4096-byte transfers; non-zero `offset`; `bufsize` not a
  sector multiple; `lba` at and past `cardSectors` → `valid == false`; `bufsize` exceeding the
  bounce-buffer capacity → clamped or rejected.
- With `ENABLE_USB_MSC` undefined: `isMscActive() == false`, `begin() == false`,
  `currentOwner() == Owner::Sd`.

Run with `pio test -e wokwi -f test_usb_msc`, then `./test.sh all` for the CI gate.

## 5. Commit Plan

1. `feat(storage): add unmount + suspend gate` — `storage::unmount()`, `setSuspended()`,
   `isSuspended()`, and the fail-fast checks in `ensureMounted`/`saveFile`/`ensureDir`.
2. `feat(logger): add TAG_USB module tag` — one `#define` alongside the existing tags.
3. `feat(usb): add USBMscManager library` — the new module: ownership FSM, MSC callbacks,
   raw sector I/O, pure policy helpers, compile-time guard.
4. `build: USB_MSC=1 env-var build toggle` — `scripts/usb_msc_flag.py` + `platformio.ini`.
5. `feat(main): wire USB MSC + camera gate` — capture gate, `setup()`/`loop()` wiring, sleep
   suppression, serial hot toggle.
6. `test(usb): unit tests for owner policy + lba` — the Unity suite.

After all commits: `./test.sh all`, `pio test -e wokwi -f test_usb_msc`, results in
`negotiation.log`.

## 6. E2E Test Plan

USB MSC cannot be simulated — Wokwi has no USB device model and the `wokwi` env does not even
build the feature. All coverage is real-hardware under a new `usb_msc` pytest marker, plus a
manual host checklist for the parts no automated harness on this rig can observe.

**Gating (`tests/e2e/usb_msc_conftest.py`).** Every witness skips — never fails — unless the
bench can actually satisfy it. Three independent gates, each with its own diagnostic:
1. **Serial device present** — `/dev/ttyACM*` / `/dev/ttyUSB*`, else skip.
2. **Firmware is a USB_MSC build** — proved by the `USB MSC initialised` boot banner rather
   than assumed, so a bench reflashed with the default firmware skips with "reflash with
   `USB_MSC=1 ./build.sh --deploy`" instead of failing tests on a board never asked to do this.
3. **A USB host is attached to the NATIVE port** — probed by sending `USB_MSC_ON` and watching
   for `MSC active`. A UART-bridge port cannot carry a device class, so on this bench the
   missing second cable is the common case, and the skip message says so.

The fixture also always sends `USB_MSC_OFF` on teardown, so a failed test never leaves the
bench board with its card locked to the host for the next one.

`test.sh` marker filters: `simulate` → `-m 'not bleak and not usb_msc'`; `real` → `-m 'bleak or
usb_msc'`. Selecting them in `real` is safe precisely because of gate 2.

### 03_robustness_and_limits/test_usb_msc_toggle.py
- **User Story**: the user turns SD sharing off and back on without unplugging the cable.
- **Steps**: wait-serial "Setup complete" → send `USB_MSC_ON` over CDC serial → wait-serial →
  send `USB_MSC_OFF` → wait-serial.
- **Assertions**: on ON, the log shows the acquire sequence (camera paused → SD unmounted →
  raw host init → media present); on OFF, the reverse (media absent → host deinit → SD
  remounted → camera resumed). The serial console stays alive across both transitions, which
  is the property media-eject buys over a full `tud_disconnect()`.

### 03_robustness_and_limits/test_usb_msc_capture_refused.py
- **User Story**: a photo requested while the computer owns the card is refused, not lost.
- **Steps**: `USB_MSC_ON` → wait for media-present → issue a capture (BLE `CAPTURE` or button)
  → `USB_MSC_OFF` → issue a capture again.
- **Assertions**: the first capture logs the refusal and writes nothing; no SD access occurs
  while MSC owns the card; the second capture succeeds and the photo id advances by exactly
  one. Covers `feature.md` §4 "refused, not silently dropped".

### 03_robustness_and_limits/test_usb_msc_capture_drain.py
- **User Story**: a photo being written when sharing starts finishes first.
- **Steps**: issue a capture, then send `USB_MSC_ON` within the write window.
- **Assertions**: the capture-complete log line precedes the SD-unmount line; the photo is
  intact afterwards. Covers the "never interrupts a write" guarantee.

### Manual host checklist (recorded in `negotiation.log` as `e2e_tested:`)
Not automatable on this rig — the harness host is also the flashing host.
1. `./build.sh --deploy --enable-usb-msc -c OV2640` over the UART bridge (no BOOT+RESET
   needed with the §4.6b default). `./deploy.sh --enable-usb-msc -c OV2640` flashes without
   the separate build step; `USB_MSC=1` in the environment is equivalent, and is what both
   flags set.
2. **Connect a second cable from the board's native USB-C port to the host.** Sharing cannot
   work over the bridge port. `lsblk` then shows a new removable device and `dmesg | tail`
   shows the MSC enumeration.
3. Mount it: the photo directory and the system log are readable; copy a photo off and open it.
4. Write a file from the host, eject, confirm the device remounted the card, and confirm the
   file is present on the next `GET /photos`.
5. Repeat step 2 from an Android phone and a Windows host to confirm cross-OS mounting.
6. Unplug without ejecting; confirm the device recovers the card and capture works.

With the native cable connected, the automated witnesses above cover 1 and most of 3–6; the
checklist is what proves the host-side filesystem view, which no on-device assertion can.

## Examples

Relevant existing code and vendored examples. Paths relative to `esp32-s3/`.

- **`examples/arduino-esp32/libraries/USB/examples/USBMSC/USBMSC.ino`** — the canonical MSC
  sketch: the `#ifndef ARDUINO_USB_MODE / #elif ARDUINO_USB_MODE == 1 / #error` guard idiom
  reused in `USBMscManager.h`, the `onRead`/`onWrite`/`onStartStop` callback signatures, the
  `usbEventCallback` switch over `ARDUINO_USB_STARTED/STOPPED/SUSPEND/RESUME_EVENT` that
  drives `isHostConnected()`, and the mandatory ordering `MSC.begin()` → `USB.begin()`.
  **Caveat**: this vendored copy is from a newer core and calls `MSC.isWritable(true)`, which
  does not exist in the installed 2.0.17 `USBMSC.h`. Do not copy that line.
- **`examples/arduino-esp32/cores/esp32/USBMSC.cpp`** — shows that `begin()`/`end()` only
  populate the LUN table and that `tud_msc_test_unit_ready_cb` returns `media_present`, which
  is what makes media-eject the correct runtime-disable mechanism (§3).
- **`examples/arduino-esp32/cores/esp32/esp32-hal-tinyusb.c`** — `tinyusb_enable_interface()`
  rejecting registration after `tinyusb_is_initialized`; the constraint behind §3.
- **`examples/arduino-esp32/libraries/USB/examples/FirmwareMSC/FirmwareMSC.ino`** and
  `cores/esp32/FirmwareMSC.cpp` — a real (non-RAM-disk) MSC backend serving a flash partition;
  the reference for servicing reads/writes from a real block device rather than a static array.
- **`lib/Storage/Storage.cpp`** — the SD mount ladder (`setPins` → `begin("/sdcard", true)`,
  3 attempts), the recursive `SdLock` and the `s_mounted` latch that `unmount()`/`setSuspended()`
  extend. Entry: `initStorage()` at line 57, `initSdLock()` at line 22.
- **`lib/CameraHandler/CameraHandler.cpp`** — the compile-time backend-swap pattern
  (`#if CAMERA_SENSOR != WOKWI_SIMULATION` around the whole hardware body) that
  `USBMscManager.cpp` copies for `ENABLE_USB_MSC`.
- **`lib/HttpServer/HttpServer.h:20-24`** — the documented reason callbacks are injected as
  function pointers instead of `extern`: `src/` is not compiled into `pio test`.
- **`scripts/no_sleep_flag.py`** — the `pre:` extra-script template for an environment-variable
  build knob, including the naming trap it documents.
- **`examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3`** — board pin-mux ground truth
  confirming the §4.7 audit: nothing this project drives touches GPIO 19/20.
