#ifndef CONFIG_H
#define CONFIG_H

#include <cstddef>
#include <cstdint>

namespace cfg {

// The application has two physical targets selected at build time:
//   Dev (default) — Freenove ESP32-S3-WROOM CAM
//   POC           — Waveshare ESP32-S3-CAM-OV5640
// Keep board differences in this file / the hardware adapters so the capture,
// radio and storage services remain board-agnostic.
#if defined(BOARD_WAVESHARE_POC)
constexpr bool WAVESHARE_POC = true;
#else
constexpr bool WAVESHARE_POC = false;
#endif

// Both boards use the SD_MMC peripheral in 1-bit mode, but their slots are
// wired to different GPIOs.
enum SdMmcPins : uint8_t {
#if defined(BOARD_WAVESHARE_POC)
    SD_MMC_CMD = 43,
    SD_MMC_CLK = 16,
    SD_MMC_D0 = 44,
#else
    SD_MMC_CMD = 38,
    SD_MMC_CLK = 39,
    SD_MMC_D0 = 40,
#endif
};

// Dev retains its direct shutter input. On the Waveshare POC the shutter is
// wired directly to GPIO6 through the EYESPI breakout's TCS-labelled pad
// (which is LCD_CS on the Waveshare FPC connector).
enum ButtonPins : uint8_t {
#if defined(BOARD_WAVESHARE_POC)
    BUTTON = 6,
    BUTTON_RETURN = 3,
#else
    BUTTON = 0,
#endif
};

#if defined(BOARD_WAVESHARE_POC)
enum I2cPins : uint8_t {
    I2C_SCL = 7,
    I2C_SDA = 8,
};
constexpr uint32_t I2C_FREQUENCY_HZ = 400000;
constexpr uint8_t PCF85063A_ADDRESS = 0x51;
// On-board CH32V003 running Waveshare's I/O-expander firmware (EXIO0..7).
// EXIO2 drives the SD slot's CS/D3 line; see pocHardware::releaseSdD3().
constexpr uint8_t IO_EXPANDER_ADDRESS = 0x24;
#endif

// ---------------------------------------------------------------------------
// RGB status indicator LED (feature: 2026-07-27-2325-8efb87e0-rgb-status-led)
// ---------------------------------------------------------------------------
// Three discrete GPIO pins driven by LEDC. Dev uses the RGB header pins; POC
// repurposes EYESPI MISO/MOSI/SCK as GPIO because no display is attached. The
// Waveshare mapping and pin audit are documented in POC_WIRING.md.
enum RgbPins : uint8_t {
#if defined(BOARD_WAVESHARE_POC)
    RGB_R = 2,  // EYESPI MISO (SCL on a reversed cable)
    RGB_G = 5,  // EYESPI SCK (INT on a reversed cable)
    RGB_B = 1,  // EYESPI MOSI (SDA on a reversed cable)
#else
    RGB_R = 48,
    RGB_G = 47,
    RGB_B = 21,
#endif
};

// LEDC channel assignment. DO NOT "fix" these back to 0/1/2: channels 0 and 1
// share timer 0 (channel N binds to timer N/2 in Arduino-ESP32 v3), and timer 0
// is already consumed by `esp_camera` for the 20 MHz XCLK on GPIO 15
// (CameraReal.cpp:54-55). Re-programming channel 0 or 1 to 5 kHz / 8-bit would
// silently overwrite timer 0 and break the camera. Channels 4/5 use timer 2
// (same freq/res, harmless share) and channel 6 uses timer 3 — all isolated
// from the camera's timer 0. See esp32_spec.md §3.3.
enum RgbLedcChannels : uint8_t {
    CH_RED = 4,    // timer 2 — off the camera's LEDC_CHANNEL_0 / TIMER_0
    CH_GREEN = 5,  // timer 2 — same freq, harmless share
    CH_BLUE = 6,   // timer 3 — independent
};

constexpr uint32_t RGB_PWM_FREQ_HZ = 5000;  // 5 kHz
constexpr uint8_t RGB_PWM_RES_BITS = 8;     // 0–255 duty
constexpr uint16_t RGB_DUTY_MAX = 255;      // (1 << RGB_PWM_RES_BITS) - 1
// ---------------------------------------------------------------------------

// Lazy remounts (ensureMounted() from capture / GET /photos) stay short: they
// can run on an HTTP handler. The boot mount gets a longer window — the card
// keeps power across an ESP32 reset, so a reset mid-write (flash, RESET,
// opening the native USB port) can leave it unresponsive for a while. Backoff
// doubles from SD_INIT_RETRY_DELAY_MS up to the cap: ~0.6 s for the lazy path,
// ~3.4 s at boot, nothing when the card answers right away.
constexpr uint32_t SD_INIT_RETRY_COUNT = 3;
constexpr uint32_t SD_BOOT_INIT_RETRY_COUNT = 6;
constexpr uint32_t SD_INIT_RETRY_DELAY_MS = 200;
constexpr uint32_t SD_INIT_RETRY_DELAY_MAX_MS = 1000;

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
// Upper bound on a saved frame. Sized for QXGA (2048x1536) JPEGs at quality 10,
// which can reach a few hundred KB; 1 MiB leaves comfortable headroom.
constexpr size_t MAX_JPEG_SIZE = 1048576;
#else
constexpr size_t MAX_JPEG_SIZE = 4096;
#endif

// --- Camera warm-up (features/2026-08-23-1405-23536a1b-photo-quality §4.3) ---
//
// The sensor's AEC/AGC/AWB are closed loops that need frames to converge. The
// device deep-sleeps and re-runs setup() on every wake, so WITHOUT this budget
// every photo — not just the first after boot — is taken before the camera has
// settled. That is the dark / colour-cast result.
//
// Spent as WALL-CLOCK, not a frame count: frame rate varies ~5x with
// resolution, so "discard 5 frames" means ~200 ms at QVGA and ~1 s at QXGA.
// The clock starts at camera::init(), which runs early in setup(), so the
// budget is normally already spent by the time the shutter is pressed and
// camera::warmUp() returns without draining anything. Only the REMAINDER is
// ever paid on the capture path.
//
// Tune from the bench: measure shutter -> [SAVED] on real hardware. Below the
// 500 ms chunked take in CaptureService (which feeds the WDT), so no watchdog
// interaction.
// Overridable so the bench can exercise and time the drain without editing
// source: -DCAMERA_WARMUP_BUDGET_MS_OVERRIDE=<ms>.
#ifndef CAMERA_WARMUP_BUDGET_MS_OVERRIDE
#define CAMERA_WARMUP_BUDGET_MS_OVERRIDE 800
#endif
constexpr uint32_t CAMERA_WARMUP_BUDGET_MS = CAMERA_WARMUP_BUDGET_MS_OVERRIDE;

// Frame buffers. 2 + CAMERA_GRAB_LATEST is what lets the sensor free-run and
// converge DURING boot instead of on the shutter path.
//
// At fb_count 1 the driver captures one frame at init, fills its only buffer,
// and then STOPS — so esp_camera_fb_get() hands back a frame taken microseconds
// after power-on no matter how long the device has been awake. Waiting cannot
// fix that; only returning the buffer lets a fresh frame be captured. Note
// CAMERA_GRAB_LATEST is documented as a no-op at fb_count 1.
//
// Cost: one extra W*H/5 buffer in PSRAM (~262 KB at SXGA, ~629 KB at QXGA
// against 8 MB) and continuous capture DMA for the whole session.
//
// ESCAPE HATCH: set this to 1 to stop the continuous background DMA. Warm-up
// still works — it just gets paid at the shutter instead of during boot. Try
// that first if the radios destabilise, before reverting anything.
#ifndef CAMERA_FB_COUNT
#define CAMERA_FB_COUNT 2
#endif
constexpr size_t CAMERA_FRAME_BUFFERS = CAMERA_FB_COUNT;

// Camera settings persistence. Its own namespace: "photos" is deliberately
// isolated to the durable id counter, and mixing a user preference into the
// namespace that guarantees photo ids are never reused would be a bad trade.
// NVS keys are capped at 15 characters.
constexpr char NVS_CAMERA_NAMESPACE[] = "camera";
constexpr char NVS_CAMERA_KEY_LIGHTFREQ[] = "lightfreq";
constexpr char NVS_CAMERA_KEY_EXPBIAS[] = "expbias";
constexpr char NVS_CAMERA_KEY_LOWLIGHT[] = "lowlight";
constexpr char NVS_CAMERA_KEY_ORIENT[] = "orient";

// Exposure bias range on the wire. Both sensor families are clamped into this;
// OV2640 is natively +/-2 and OV3660/OV5640 +/-5, so the wider one is scaled.
constexpr int8_t CAMERA_EXPOSURE_BIAS_MIN = -2;
constexpr int8_t CAMERA_EXPOSURE_BIAS_MAX = 2;

// --- Device clock (features/2026-12-13-1137-cfb2f3e2-rtc-photo-time) ---------
//
// The plausible-instant window, contracts/http/openapi.yaml `ClockState.utc`
// and gatt-profile.yaml `SET_CLOCK:`. The upper bound is NOT arbitrary: the
// toolchain's time_t is 32-bit signed (newlib _WANT_USE_LONG_TIME_T), so
// anything past 2038-01-19 would wrap inside libc.
constexpr uint32_t CLOCK_UTC_MIN = 1704067200;  // 2024-01-01T00:00:00Z
constexpr uint32_t CLOCK_UTC_MAX = 2145916799;  // 2037-12-31T23:59:59Z
// UTC offset in minutes EAST of UTC, a multiple of 15.
constexpr int16_t CLOCK_OFFSET_MIN = -720;
constexpr int16_t CLOCK_OFFSET_MAX = 840;
constexpr int16_t CLOCK_OFFSET_STEP = 15;
// Its own namespace, for the same reason as "camera": "photos" guards the id
// counter and nothing else may share it. The key's PRESENCE is the "an app set
// this clock" marker on the battery-backed RTC board (esp32_spec.md §1.1).
constexpr char CLOCK_NVS_NAMESPACE[] = "clock";
constexpr char CLOCK_NVS_KEY_OFFSET[] = "off";
// Longest CLOCK: csv is "set=1,utc=2145916799,utc_offset=-720" (36 chars).
constexpr size_t CLOCK_CSV_BUF_SIZE = 48;
// The APP1 the capture path inserts is exactly 106 bytes; this is the build
// buffer and the slack saveFileParts() allows over MAX_JPEG_SIZE.
constexpr size_t EXIF_APP1_MAX = 128;
// How much of a stored JPEG is read back to recover taken_at. The APP1 sits at
// offset 2, or 20 behind the Wokwi mock's APP0, so it ends well inside this.
constexpr size_t EXIF_SCAN_BYTES = 256;
constexpr char HTTP_HEADER_PHOTO_TAKEN_AT[] = "X-Photo-Taken-At";

constexpr size_t FILENAME_BUF_SIZE = 32;

// Directory on the SD card where captured photos are stored. Created on demand
// by the storage layer (SD.open does not auto-create parent directories).
constexpr char PHOTO_DIR[] = "/photos";

constexpr char UPLOAD_DIR[] = "/uploads";

// STA/HOTSPOT association + DHCP budget. Matches Arduino-ESP32's default
// `WiFiSTAClass::waitForConnectResult(timeoutLength = 60000)`
// (framework-arduinoespressif32 libraries/WiFi/src/WiFiSTA.h). Under a live
// BLE GATT session the arbiter often completes STA_CONNECTED in ~1–2 s but
// starves DHCP; 10–25 s was too short and produced ASSOC_LEAVE after a false
// timeout. Prefer=WIFI + sleep=NONE at beginConnect still apply during wait.
constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS = 60000;

// Wi-Fi provisioning scan tuning (feature: smart-wifi-provisioning).
// `WIFI_SCAN_MAX_NETWORKS` caps the SSID harvest buffer. 20 is generous for
// 2.4 GHz and keeps the array <= ~640 B.
//
// Arduino-ESP32's async `scanComplete()` times out at `max_ms_per_chan * 20`
// and clears WIFI_SCANNING_BIT — with 150 ms that is only 3 s, which is too
// short under BLE coexistence (SCAN_DONE arrives later → empty NETWORKS:).
// Pass `WIFI_SCAN_ASYNC_MS_PER_CHANNEL` (500 → 10 s timeout) to async
// `WiFi.scanNetworks`; active dwell max rises to 500 ms/channel as a side
// effect of the Arduino API bundling timeout with dwell.
constexpr uint8_t WIFI_SCAN_MAX_NETWORKS = 20;
constexpr uint16_t WIFI_SCAN_ASYNC_MS_PER_CHANNEL = 500;

// Inactivity window (device-side autonomous sleep). feature.md §2 pins the
// target at 120 s. Was 300000 (5 min) before the heartbeat feature; lowered
// so the device sleeps within ~2 min of the app abandoning the link.
//
// Anchored on the same "last HTTP request / last BLE write" instant as
// WIFI_SURFACE_IDLE_TIMEOUT_MS, and the sleep check is additionally gated
// behind WIFI_TEARDOWN_GRACE_MS (see both, below): a live Wi-Fi transport
// suppresses the sleep check, so lowering this without lowering
// WIFI_SURFACE_IDLE_TIMEOUT_MS just moves the effective sleep point out to the
// Wi-Fi surface's timeout.
constexpr uint32_t IDLE_TIMEOUT_MS = 120000;

// Debug-only: build with `NO_SLEEP=1 ./build.sh --deploy` (see
// scripts/no_sleep_flag.py) to keep the board awake for an investigation
// session. Under the exclusivity invariant there is no BLE heartbeat left to
// prove the device is in use while Wi-Fi is up, so an operator reading logs or
// poking the device from a laptop is indistinguishable from an abandoned one —
// which makes Wi-Fi debugging a race against three timers.
//
// Suppresses exactly three things, all of them IDLE timers:
//   - IDLE_TIMEOUT_MS deep sleep              (main.cpp loop())
//   - BLE_ADVERTISING_WINDOW_MS deep sleep    (main.cpp loop())
//   - WIFI_SURFACE_IDLE_TIMEOUT_MS teardown   (Transport processWifiSurfaceLifetime)
//
// Deliberately NOT suppressed: the explicit `SLEEP` / `TRANSFER_COMPLETE` BLE
// commands (they stay the operator's manual off switch) and the
// LOOP_TASK_WDT_TIMEOUT_S watchdog (a reboot from a wedged loop() is a real
// signal, not noise). Failure-detection bounds — WIFI_CONNECT_TIMEOUT_MS,
// BLE_SWITCH_WAIT_LINK_READY_MS, CAPTURE_WAIT_TIMEOUT_MS — are untouched too:
// disabling those would hang rather than help.
//
// Consumed as a constexpr bool tested with a plain `if`, not `#if`, so both
// branches stay compiled under the wokwi env's -Werror and `pio check`; the
// constant folds away entirely in a default build.
// The macro is BABY_NO_SLEEP, not NO_SLEEP: ESP-IDF's esp32s3/rom/rtc.h uses
// NO_SLEEP as an enumerator, so defining that name breaks the framework build.
// The *environment variable* is still plain `NO_SLEEP`.
#ifndef BABY_NO_SLEEP
#define BABY_NO_SLEEP 0
#endif
constexpr bool SLEEP_DISABLED = (BABY_NO_SLEEP != 0);

// Long-press threshold: hold >= this many ms to enter the BLE advertising
// window instead of capturing a photo. Coarse timing; polled, no ISR.
//
// 3 s rather than the original 2 s: the short press is now radio-silent and
// sleeps immediately after the capture, so the two gestures have genuinely
// different outcomes and the long one has to be hard to trigger by accident.
// `classifyWakePress()` busy-polls up to this budget at the top of setup(), so
// raising it also lengthens a long-press boot by the same amount.
constexpr uint32_t BUTTON_LONG_PRESS_MS = 3000;

// Button debounce sample period used by ButtonPress::poll() to qualify a
// release (sustained !held for this many ms flips Pressing -> Short).
constexpr uint32_t BUTTON_DEBOUNCE_MS = 20;

// Hard cap on the long-press BLE advertising window, measured from the
// threshold-crossing instant (not from release). After this elapses with no
// app-level activity, the device sleeps.
constexpr uint32_t BLE_ADVERTISING_WINDOW_MS = 120000;

constexpr size_t HTTP_CHUNK_SIZE = 1460;

// Hard ceiling on one bulk HTTP transfer (photo / perftest).
//
// ITS JOB CHANGED, ITS VALUE DID NOT. It used to exist because the synchronous
// WebServer served ONE connection at a time on loopTask, so a wedged client
// dribbling at kbit/s rates (hardware-observed: 34 KB in 45 s) starved every
// other request — capture POSTs included. Async serves connections concurrently
// on its own task, so that starvation is designed out. What remains is a
// RESOURCE bound: a wedged client holds an open File handle and an lwIP PCB for
// as long as it likes, and the SSE listener cap means sockets are not free.
// Healthy transfers finish in a few seconds; anything hitting this ceiling is a
// diagnosis, not a download worth saving.
constexpr uint32_t HTTP_TRANSFER_DEADLINE_MS = 30000;

constexpr char BLE_DEVICE_NAME[] = "baby";

// NO Wi-Fi NVS namespace any more. The `wifi_creds` namespace (credentials,
// then the `provisioning_strategy` preference) is gone: nothing about a
// connection survives a power cycle, and there is no stored network for a
// strategy to choose between (see WifiManager.cpp).

// Durable per-photo identifier counter (feature.md §2 Uniqueness/Durability).
// Its own NVS namespace so nothing else in NVS can reset the photo counter
// (and vice versa). Key length is within the 15-char NVS limit.
constexpr char NVS_PHOTO_NAMESPACE[] = "photos";
constexpr char NVS_PHOTO_NEXT_ID_KEY[] = "next_id";

// Ceiling from feature.md §2 / openapi `^[0-9]{1,6}$`. Saturates, never wraps.
constexpr uint32_t PHOTO_ID_MAX = 999999;
constexpr size_t PHOTO_ID_MAX_DIGITS = 6;

// How many photos one release call may remove.
//
// A bound, not a target: the two arrays it sizes are stack-allocated in
// photoStore::removeBelow, and a directory walk must never size an allocation
// from whatever the card happens to hold. A client with more to release simply
// calls again — the operation is idempotent, so repeating it is free.
//
// 64 * (4 + 4) bytes is half a kilobyte of stack, which loopTask affords.
constexpr size_t PHOTO_RELEASE_BATCH_MAX = 64;

// How many identifiers one index page may carry, for the same reason.
constexpr size_t PHOTO_INDEX_PAGE_MAX = 64;

constexpr char HTTP_CONTENT_TYPE_JPEG[] = "image/jpeg";

// ---------------------------------------------------------------------------
// Fast photo preview (features/2026-08-22-2355-855c85cb-fast-photo-preview)
// ---------------------------------------------------------------------------
// GET /photos/{id}?size=full|preview. Unrecognised values are treated as
// `full`: an invalid enum is a client bug, and answering 400 would create
// exactly the "error that only exists because of this feature" the contract
// forbids.
constexpr char HTTP_ARG_PHOTO_SIZE[] = "size";
constexpr char HTTP_PHOTO_SIZE_FULL[] = "full";
constexpr char HTTP_PHOTO_SIZE_PREVIEW[] = "preview";

// Which level of detail a response actually carries. Emitted on BOTH levels
// and on 304 as well as 200 — the client's whole substitution test is
// `X-Photo-Size !== "preview"`, with an ABSENT header meaning `full` (firmware
// predating this feature ignores the query parameter and sends none).
constexpr char HTTP_HEADER_PHOTO_SIZE[] = "X-Photo-Size";

// Preview cache directive. 300 s, not 60: a user switching screens and back is
// usually past a minute, so the shorter TTL bought almost nothing against the
// re-open requirement. The window is the CLIENT's — the device never serves a
// stale preview, because previewStore::clearAll() drops the cache whenever ids
// may have been reissued (reconcileWithStorage) or the card may have changed
// underneath us (resumeAfterMsc). `private`, never `public`: these are photos
// of a child on a private link, and no shared cache may hold them.
constexpr char HTTP_PREVIEW_CACHE_CONTROL[] = "private, max-age=300";

// Derived-data directory, deliberately NOT PHOTO_DIR. Keeping thumbs out of
// /photos means photoStore::reconcileWithStorage() — which linearly walks every
// entry of that directory — sees exactly the entry count it sees today.
// Co-locating would be SAFE (its strlen(base)==16 filter skips a longer thumb
// name) but would double the cost of the one scan that already worries about a
// card holding thousands of photos.
constexpr char PREVIEW_DIR[] = "/thumbs";

// Bounded wait in GET /photos/{id}?size=preview for a preview the Core-1 task
// is still producing for THIS id. Runs inside WebServer::handleClient() on
// loopTask, so it stalls other TCP traffic for its duration — the same trade
// handleHttpCaptureRequest already makes, at a quarter of the budget. Only
// reachable while a generation for the requested id is actually in flight, so
// at most ONE request can ever be waiting; on expiry the handler serves the
// full photo rather than erroring.
constexpr uint32_t HTTP_PREVIEW_WAIT_TIMEOUT_MS = 1500;

// Poll granularity for that wait. Short enough that the handler returns
// promptly once Core 1 commits, long enough not to spin loopTask.
constexpr uint32_t HTTP_PREVIEW_WAIT_POLL_MS = 10;

// Smallest acceptable preview width in pixels. PreviewStore picks the LARGEST
// tjpgd scale (1/8, 1/4, 1/2, 1/1) whose output width still reaches this, so
// one number drives every sensor profile:
//   UXGA 1600 -> 1/8 -> 200x150     QXGA 2048 -> 1/8 -> 256x192
// Raising it to 320 selects 1/4 on both: ~1.6x the decode time (tjpgd skips
// the IDCT ENTIRELY at 1/8, emitting the DC coefficient alone) and 4x the
// RGB565 intermediate. Measure before changing it.
#ifndef PHOTO_PREVIEW_MIN_WIDTH
#define PHOTO_PREVIEW_MIN_WIDTH 160
#endif
constexpr uint16_t PREVIEW_MIN_WIDTH = PHOTO_PREVIEW_MIN_WIDTH;

// JPEG quality for the preview encoder. NOTE THE INVERTED SCALE: this feeds
// jpge via fmt2jpg_cb, where quality is 1..100 and HIGHER IS BETTER — the
// opposite of the sensor's PHOTO_JPEG_QUALITY (0..63, lower is better).
// Confusing the two produces either a 1 KB smear or a 60 KB "preview".
#ifndef PHOTO_PREVIEW_JPEG_QUALITY
#define PHOTO_PREVIEW_JPEG_QUALITY 70
#endif
constexpr uint8_t PREVIEW_JPEG_QUALITY = PHOTO_PREVIEW_JPEG_QUALITY;

// Recent previews kept in PSRAM. With SD persistence this is a LATENCY cache,
// not a correctness one — a miss costs a ~10 KB SD read, not a 500 KB transfer.
#ifndef PHOTO_PREVIEW_CACHE_SLOTS
#define PHOTO_PREVIEW_CACHE_SLOTS 3
#endif
constexpr size_t PREVIEW_CACHE_SLOTS = PHOTO_PREVIEW_CACHE_SLOTS;

// Write a copy of each preview under PREVIEW_DIR. 0 leaves the PSRAM cache as
// the only tier (previews then die with a reboot and with LRU eviction).
#ifndef PHOTO_PREVIEW_PERSIST
#define PHOTO_PREVIEW_PERSIST 1
#endif

// Maximum permitted aspect-ratio drift between a photo and its preview, in
// parts per thousand. The contract requires both levels to share an aspect
// ratio so the swap cannot change the shape of the picture. Integer division
// by the tjpgd scale is exact for both shipping framesizes (1600x1200 ->
// 200x150, 2048x1536 -> 256x192) but NOT in general — at 1/8 a 1284x968 mode
// would drift 0.6% — so chooseScale() enforces this rather than assuming it.
constexpr uint32_t PREVIEW_ASPECT_TOLERANCE_PPT = 5;

// Hard ceiling on one encoded preview. At 200x150 / quality 70 the encoder
// lands at 6-12 KB; 32 KB is a fence against a pathological high-entropy
// frame, not a working size. Exceeding it aborts the encode and leaves the
// photo preview-less (served full) rather than eating PSRAM and card space.
constexpr size_t PREVIEW_MAX_BYTES = 32768;

// Largest RGB565 intermediate PreviewStore will place in INTERNAL RAM when no
// PSRAM is available (the `wokwi` env, whose mock frame is 64x48). Real
// hardware needs 60-98 KB, far above this, so a board with PSRAM missing or
// mis-strapped skips the preview instead of exhausting the internal heap.
constexpr size_t PREVIEW_INTERNAL_FALLBACK_MAX = 8192;

// Bounded acquisition for the PreviewStore metadata mutex. Only ever held
// across pointer bookkeeping — never across a decode, an SD op or a socket
// write — so a contended take means something is genuinely wrong.
constexpr uint32_t PREVIEW_LOCK_TIMEOUT_MS = 200;

// Anchored on the same "last HTTP request" instant as IDLE_TIMEOUT_MS —
// lowering one without the other lets a joined-but-silent client hold the
// device awake for the difference. Override for an E2E build that wants to
// prove the timeout cheaply with `-DWIFI_SURFACE_IDLE_TIMEOUT_MS_DEFAULT=<ms>`
// (the macro is separate from the constant so
// `cfg::WIFI_SURFACE_IDLE_TIMEOUT_MS` stays a namespaced constant rather than
// expanding to `cfg::<number>`).
//
// RE-DERIVED (hotspot-mode feature). The previous 160 000 ms was justified
// ENTIRELY by the app's worst-case device-AP join window — 3 x 30 s
// WifiNetworkSpecifier retries + a 30 s post-join health probe = 123 000 ms
// flat, plus ~30% margin. The device no longer hosts a network, so the app
// never joins anything and that entire derivation is void. Inheriting the
// number would have been cargo-cult.
//
// The bound that replaces it: HTTP activity is now the ONLY presence signal.
// A device that joined someone else's network cannot observe who is there the
// way its own AP could (no station table), so the deferral that used to hold
// an idle AP up while a client sat associated is gone with it.
//   * The app polls GET /status every 20 s while foregrounded
//     (ui/src/constants/ble.ts). 120 000 ms is six consecutive missed polls —
//     well past "the app is briefly busy" and squarely at "the app is
//     backgrounded or gone".
//   * Deliberately EQUAL to IDLE_TIMEOUT_MS rather than staggered above it.
//     The stagger existed to keep the AP alive across a join window that no
//     longer exists; aligning the two idle bounds is now the simpler and more
//     defensible story, and shutdownWifiSurface()'s power::noteActivity()
//     reset is what grants the fresh reconnect window regardless of ordering.
//   * Comfortably exceeds BLE_SWITCH_WAIT_LINK_READY_MS (30 s), so a
//     coexistence-window switch can never race this deadline — belt to the
//     braces of the explicit switch-pending deferral in the lifetime pump.
//
// KNOWN CONSEQUENCE, accepted: a backgrounded app now loses its Wi-Fi session
// after this window where an associated-but-silent client used to hold the
// the surface up indefinitely. See feature.md §5.
#ifndef WIFI_SURFACE_IDLE_TIMEOUT_MS_DEFAULT
#define WIFI_SURFACE_IDLE_TIMEOUT_MS_DEFAULT 120000
#endif
constexpr uint32_t WIFI_SURFACE_IDLE_TIMEOUT_MS = WIFI_SURFACE_IDLE_TIMEOUT_MS_DEFAULT;

// Flush window between "the Wi-Fi surface must go down" and actually dropping
// the radio.
// httpServer::stop() DELETES the WebServer and with it the client socket, so an
// explicit POST /bluetooth teardown would otherwise race its own 200 OK
// to the phone. loop() keeps pumping handleClient() through this window, and
// deep sleep is held off for the same span afterwards so final ACKs/FINs get
// out. Applies to every Wi-Fi transport.
constexpr uint32_t WIFI_TEARDOWN_GRACE_MS = 2000;

constexpr char BLE_SERVICE_BABY_CONTROL[] = "a1b2c3d4-1234-5678-9abc-def012345678";
constexpr char BLE_CHAR_COMMAND[] = "a1b2c3d4-1234-5678-9abc-def012345679";
constexpr char BLE_CHAR_STATUS[] = "a1b2c3d4-1234-5678-9abc-def01234567a";
constexpr char BLE_CHAR_LOG_CONTROL[] = "a1b2c3d4-1234-5678-9abc-def01234567b";
constexpr char BLE_CHAR_LOG_STREAM[] = "a1b2c3d4-1234-5678-9abc-def01234567c";

// BLE log streaming opcodes (Log Control characteristic, uint8).
// NORMATIVE per feature.md §2 / contracts/ble/gatt-profile.yaml.
constexpr uint8_t BLE_LOG_OPCODE_STOP = 0x00;
constexpr uint8_t BLE_LOG_OPCODE_START = 0x01;

// BLE MTU policy (per feature.md §2 / gatt-profile.yaml).
//   target    : requested via NimBLEDevice::setMTU(...); max supported by NimBLE.
//   min       : below this, the device REFUSES to start streaming (WARNING).
//   app_max   : the app MUST buffer up to this many bytes per log line.
constexpr uint16_t BLE_MTU_TARGET = 512;
constexpr uint16_t BLE_MTU_MIN_STREAMING = 256;
constexpr uint16_t BLE_LOG_APP_BUFFER_MAX = 512;

// Preferred BLE connection interval range (units are 1.25 ms).
// 80–160 → 100–200 ms: above Chrome/BlueZ ~30 ms drop threshold, and leaves
// RF time for STA under software coexistence when paired with slave latency.
constexpr uint16_t BLE_ADV_CONN_INTERVAL_MIN = 80;   // 100 ms
constexpr uint16_t BLE_ADV_CONN_INTERVAL_MAX = 160;  // 200 ms

// Applied on connect and again when Wi-Fi is connecting / up. Deliberately the
// SAME interval window as the advertising preferred params (aliases, not a
// second pair of magic numbers — two independently-edited copies of 80/160 is
// how they silently drift apart); only the slave latency differs, letting the
// peripheral skip connection events so Wi-Fi gets ARP/DHCP/HTTP airtime
// without tearing BLE down. Supervision timeout is 10 ms units (400 → 4000 ms).
constexpr uint16_t BLE_WIFI_COEX_CONN_INTERVAL_MIN = BLE_ADV_CONN_INTERVAL_MIN;
constexpr uint16_t BLE_WIFI_COEX_CONN_INTERVAL_MAX = BLE_ADV_CONN_INTERVAL_MAX;
constexpr uint16_t BLE_WIFI_COEX_LATENCY = 4;
// Must exceed (1 + latency) * intervalMax * 2 = (1+4)*200ms*2 = 2000 ms.
constexpr uint16_t BLE_CONN_SUPERVISION_TIMEOUT = 400;  // 4000 ms

// After Wi-Fi SCAN_DONE the radio is still Wi-Fi-biased; a single Status
// notify is often dropped before the next BLE connection event (firmware
// logs NETWORKS: while the app never sees it; short PONG later still works).
// Prefer BT, wait ≥ one adv-max connection event, then notify this many times.
constexpr uint32_t BLE_NETWORKS_NOTIFY_GAP_MS = 250;
constexpr uint8_t BLE_NETWORKS_NOTIFY_ATTEMPTS = 3;

// BLE log ring buffer (device-side LOG stream staging). Drop-oldest on
// overflow; bounded so the producer (logger::log) never blocks the BLE/HTTP
// task. Sized in bytes.
constexpr size_t LOG_BLE_RING_BUFFER_SIZE = 4096;

// `log_ble_stream` task pacing. The task sleeps IDLE_DELAY_MS whenever there is
// nothing to send (streaming off, no subscriber, or an empty ring) and drains up
// to BATCH_MAX lines per wakeup otherwise, so a burst is not rate-limited to one
// notify per tick (which would overflow the ring and force drop-oldest eviction).
constexpr uint32_t BLE_LOG_STREAM_IDLE_DELAY_MS = 50;
constexpr size_t BLE_LOG_STREAM_BATCH_MAX = 8;

constexpr char FIRMWARE_REVISION[] = "baby-fw-1.0.0";

constexpr char BLE_PAYLOAD_LINK_READY[] = "LINK_READY";
constexpr char BLE_PAYLOAD_PING[] = "PING";
constexpr char BLE_PAYLOAD_PONG[] = "PONG";
// Wi-Fi provisioning status tokens (feature: smart-wifi-provisioning /
// contracts/ble/gatt-profile.yaml). `WIFI_READY:<ip>` is the double-notify
// success tail following `CONNECTED:<mode>`; `WIFI_FAILED` is the single
// failure path. `NETWORKS` carries no trailing `:` here — the colon is
// concatenated in `bleConnectivity::notifyNetworks` so the payload-token
// constant matches the colon-free style of `LINK_READY` / `PONG` / etc.
constexpr char BLE_PAYLOAD_WIFI_READY[] = "WIFI_READY";
constexpr char BLE_PAYLOAD_WIFI_FAILED[] = "WIFI_FAILED";
constexpr char BLE_PAYLOAD_NETWORKS[] = "NETWORKS";
// v2 transport token (colon concatenated by notify helpers).
constexpr char BLE_PAYLOAD_TRANSPORT[] = "TRANSPORT";
// New heartbeat / sleep-vocabulary tokens (feature.md §2). Carried by the
// existing Command (write) and Status (notify) characteristics — no new
// characteristics. `SLEEP` is the app→device manual sleep request; the device
// runs the same sleep sequence as the inactivity-timeout path. `GOING_TO_SLEEP`
// is the device→app notice emitted exactly once before the BLE radio is torn
// down (inactivity-timeout or `SLEEP`), so the app can move to a "sleeping"
// presentation instead of seeing an abrupt disconnect.
constexpr char BLE_PAYLOAD_SLEEP[] = "SLEEP";
constexpr char BLE_PAYLOAD_GOING_TO_SLEEP[] = "GOING_TO_SLEEP";
// Emitted on Status as `LOG_REFUSED_MTU:<negotiated>` when a START opcode is
// refused because the negotiated MTU is below BLE_MTU_MIN_STREAMING. Log
// Control cannot NACK, so this is the only way the app learns the stream never
// started.
constexpr char BLE_PAYLOAD_LOG_REFUSED_MTU[] = "LOG_REFUSED_MTU";
// Status tokens (colon concatenated by the notify helpers, matching the
// NETWORKS / TRANSPORT style). PHOTO:<id> / PHOTO_FAILED — remote
// photo capture (feature.md §2). Command-side CAPTURE is matched by string
// literal in the parser (only Status-side tokens live in cfg::).
constexpr char BLE_PAYLOAD_PHOTO[] = "PHOTO";
constexpr char BLE_PAYLOAD_PHOTO_FAILED[] = "PHOTO_FAILED";
// Switchable transport (feature: switchable-transport / contracts/ble
// gatt-profile.yaml). SWITCHING:<kind> is emitted mid-switch (the target
// kind); SWITCH_FAILED:<kind> is emitted on a switch that fails, the device
// staying on its prior transport (the requested kind). Colon concatenated by
// bleConnectivity::notifySwitch{, Failed}, matching the NETWORKS / TRANSPORT style.
constexpr char BLE_PAYLOAD_SWITCHING[] = "SWITCHING";
constexpr char BLE_PAYLOAD_SWITCH_FAILED[] = "SWITCH_FAILED";
// SWITCH:ble bounded wait for a BLE central to (re-)subscribe on the link the
// device advertises BESIDE its kept Wi-Fi transport (esp32_spec §4.3 /
// Amendment 7 / feature.md §2.3.1 R1 #2). Kept at the contract's ≤ 30 s cap
// so the app's client-side switch timeout can match (≥ this value). On
// timeout the device emits SWITCH_FAILED:ble and drops BLE again; Wi-Fi never
// went down, so the device is exactly where the switch started.
constexpr uint32_t BLE_SWITCH_WAIT_LINK_READY_MS = 30000;

// SSE `status` heartbeat period (contracts/http/openapi.yaml `GET /events`).
// Two jobs in one tick: it lets a listener tell a quiet device from a dead link,
// and it is the only place besides the connect snapshot that carries
// `storage_free` — which is deliberately NOT on every event, because the figure
// needs the SD card lock that the capture path is on.
constexpr uint32_t HTTP_SSE_HEARTBEAT_MS = 15000;

// Photo capture FreeRTOS task (Core 1). Camera + SD write must not share the
// Arduino loopTask with WiFi/BLE/HTTP (those stay on Core 0). Stack sized for
// capturePhotoToStorage + ~1 KB logger frames on the same call chain.
constexpr uint32_t PHOTO_CAPTURE_TASK_STACK = 12288;
constexpr uint32_t PHOTO_CAPTURE_TASK_PRIORITY = 2;
constexpr int PHOTO_CAPTURE_TASK_CORE = 1;

// Bounded flush window before `NimBLEDevice::deinit(true)` (feature.md §2).
// NimBLE notify() is async: the controller ships the queued PDU on the next
// BLE connection event, so anything queued right before a deinit is lost
// unless we wait for that event.
//
// Sizing: a connected link runs at BLE_WIFI_COEX_CONN_INTERVAL_MAX (200 ms)
// with BLE_WIFI_COEX_LATENCY = 4, so the peripheral may legally skip 4 events
// and the next guaranteed transmit opportunity is (1 + 4) * 200 ms = 1000 ms
// away. 1200 ms covers that worst case with margin. (The old 200 ms value was
// sized against a 30–50 ms interval and no latency — both stale since the
// coex params landed, which silently made GOING_TO_SLEEP droppable.)
//
// Blocking `delay()` is acceptable here: both callers are teardown paths, the
// loopTask watchdog budget (LOOP_TASK_WDT_TIMEOUT_S) is far larger, and the
// BLE controller ships the queued PDU from its own host task regardless of
// the main task blocking.
constexpr uint32_t BLE_NOTIFY_FLUSH_MS = 1200;

// Bounded wait for in-flight `notifyStatus()` callers (NimBLE host task,
// Core-1 photo task) to leave the characteristic pointers alone before
// `teardown()` frees them, and for the `log_ble_stream` task to leave its
// notify batch. Exceeding it is logged and the teardown proceeds — a stuck
// notifier must not wedge the transport switch forever.
constexpr uint32_t BLE_TEARDOWN_QUIESCE_MS = 300;

// Bounded acquisition for the cross-core SD mutex. SD_MMC work is serialised
// across the Core-1 capture task, the Core-0 HTTP handlers and the logger
// flush; an unbounded `portMAX_DELAY` take turns one wedged SD op (card pulled
// mid-write, bad card) into a permanent deadlock that survives every recovery
// path. Callers check `SdLock::held()` and fail the request instead.
constexpr uint32_t SD_LOCK_TIMEOUT_MS = 10000;

// Bounded wait in `requestCapture(waitForDone=true)` for the Core-1 worker.
// Covers camera::capture() + a full-resolution SD write with headroom; on
// expiry the caller gives up rather than blocking loopTask forever.
constexpr uint32_t CAPTURE_WAIT_TIMEOUT_MS = 20000;

// Deadline for the HTTP `POST /capture` path specifically — now the lifetime of
// a PAUSED request, not of a blocking wait. The request is parked and resolved
// from loop(), so the surface is no longer starved for its duration and the
// original justification for tightening it (a blocking wait inside
// WebServer::handleClient() on loopTask) no longer applies.
//
// The value is deliberately UNCHANGED at 6 s: relaxing it back toward
// CAPTURE_WAIT_TIMEOUT_MS is now defensible but needs its own bench evidence,
// and it is not what this feature is testing. The app's own per-attempt budget is
// HTTP_CAPTURE_TIMEOUT_MS = 8 s: answering a truthful 500 inside that window
// (the capture keeps finishing in the background; a blind retry then gets an
// honest 409 CAPTURE_IN_PROGRESS) beats letting the app time out against a
// still-blocked server. Typical captures are ~400 ms — this only bites when
// the camera or SD genuinely wedges.
constexpr uint32_t HTTP_CAPTURE_WAIT_TIMEOUT_MS = 6000;

// Task-watchdog budget for loopTask while in connectivity mode. loopTask is
// pinned to Core 0 with the WiFi/BLE stacks, so the IDLE0 subscription is
// dropped (a busy loop starves IDLE0 and panics on the *idle* task, which is
// not the fault we want to catch) — but the TWDT itself stays ARMED on
// loopTask, because a wedged loop() is exactly the failure that needs a
// reboot. The budget must exceed the longest legitimate blocking stretch:
// waitForCaptureIdle() (15 s) > SD_LOCK_TIMEOUT_MS (10 s) > the notify flush.
constexpr uint32_t LOOP_TASK_WDT_TIMEOUT_S = 30;

// ---------------------------------------------------------------------------
// USB Mass Storage (built only when USB_MSC=1 — see scripts/usb_msc_flag.py)
// ---------------------------------------------------------------------------
// No pin entries here on purpose: USB D+/D- are fixed at GPIO 19/20 by the SoC
// and are not part of any bus this project drives (camera, SdMmcPins 38/39/40,
// ButtonPins 0, RgbPins 47/48/21 are all clear of them).

// SCSI INQUIRY strings the host shows for the drive. The lengths are hard
// limits in USBMSC: vendor ≤8, product ≤16, revision ≤4 chars — longer strings
// are silently truncated into the inquiry response.
constexpr char USB_MSC_VENDOR_ID[] = "Baby";
constexpr char USB_MSC_PRODUCT_ID[] = "SD Card";
constexpr char USB_MSC_PRODUCT_REV[] = "1.0";

// Bounce buffer for MSC sector I/O. Must equal CONFIG_TINYUSB_MSC_BUFSIZE
// (4096 in the qio_opi SDK) so a full host transfer fits in one pass. Bouncing
// is not optional: TinyUSB's own buffer is neither guaranteed DMA-capable nor
// 4-byte aligned, and sdmmc_read_sectors/sdmmc_write_sectors require both.
constexpr uint32_t USB_MSC_IO_BUF_SIZE = 4096;
constexpr uint32_t USB_MSC_SECTOR_SIZE = 512;

// Bounded wait for in-flight MSC callbacks to leave the card before the SDMMC
// host is de-initialised. The TinyUSB task services one transfer at a time, so
// this only ever covers a single sector op; exceeding it is logged and the
// teardown proceeds rather than wedging the ownership handover forever.
constexpr uint32_t USB_MSC_IO_DRAIN_TIMEOUT_MS = 3000;

// Bounded wait for the Core-1 capture task to finish before handing the card to
// the host. Matches the existing waitForCaptureIdle() bound: a full-resolution
// capture + SD write must never be interrupted mid-write (feature.md §2).
constexpr uint32_t USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS = 15000;

}  // namespace cfg

#endif
