#ifndef CONFIG_H
#define CONFIG_H

#include <cstddef>
#include <cstdint>

namespace cfg {

// microSD slot on the Freenove ESP32-S3 board is hard-wired to the SD_MMC
// peripheral in 1-bit mode (the example header marks these "do not modify").
// It is NOT an SPI card, and these pins are dedicated — they don't overlap the
// camera bus.
enum SdMmcPins : uint8_t {
    SD_MMC_CMD = 38,
    SD_MMC_CLK = 39,
    SD_MMC_D0 = 40,
};

// GPIO 0 (BOOT) — RTC-capable so it can drive ext1 deep-sleep wakeup. Kept off
// the camera bus (the old GPIO 4 collided with the camera's SCCB SDA line).
enum ButtonPins : uint8_t {
    BUTTON = 0,
};

// ---------------------------------------------------------------------------
// RGB status indicator LED (feature: 2026-07-27-2325-8efb87e0-rgb-status-led)
// ---------------------------------------------------------------------------
// Three discrete GPIO pins driven by the Arduino-ESP32 v3 LEDC peripheral.
// Pins were chosen off every existing bus (camera, SD_MMC, button, strapping,
// SPI flash/PSRAM) — see esp32_spec.md §3.1 / §3.2 for the conflict audit.
enum RgbPins : uint8_t {
    RGB_R = 48,
    RGB_G = 47,
    RGB_B = 21,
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

constexpr uint32_t SD_INIT_RETRY_COUNT = 3;
constexpr uint32_t SD_INIT_RETRY_DELAY_MS = 200;

#if defined(CAMERA_SENSOR) && CAMERA_SENSOR != WOKWI_SIMULATION
// Upper bound on a saved frame. Sized for QXGA (2048x1536) JPEGs at quality 10,
// which can reach a few hundred KB; 1 MiB leaves comfortable headroom.
constexpr size_t MAX_JPEG_SIZE = 1048576;
#else
constexpr size_t MAX_JPEG_SIZE = 4096;
#endif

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
// SOFTAP_IDLE_TIMEOUT_MS, and the sleep check is additionally gated behind
// SOFTAP_TEARDOWN_GRACE_MS (see both, below): a live SoftAP suppresses the
// sleep check, so lowering this without lowering SOFTAP_IDLE_TIMEOUT_MS just
// moves the effective sleep point out to the AP's timeout.
constexpr uint32_t IDLE_TIMEOUT_MS = 120000;

// Debug-only: build with `NO_SLEEP=1 ./build.sh --deploy` (see
// scripts/no_sleep_flag.py) to keep the board awake for an investigation
// session. Under the exclusivity invariant there is no BLE heartbeat left to
// prove the device is in use while Wi-Fi is up, so an operator reading logs or
// poking the AP from a laptop is indistinguishable from an abandoned device —
// which makes Wi-Fi debugging a race against three timers.
//
// Suppresses exactly three things, all of them IDLE timers:
//   - IDLE_TIMEOUT_MS deep sleep              (main.cpp loop())
//   - BLE_ADVERTISING_WINDOW_MS deep sleep    (main.cpp loop())
//   - SOFTAP_IDLE_TIMEOUT_MS AP teardown      (main.cpp processSoftApLifetime)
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

// SD read granularity for GET /photos/{id}. Each chunk is one SdLock
// acquisition + one file.read + one client.write, so 16 KB cuts the mutex
// round-trips ~11x versus HTTP_CHUNK_SIZE and lets SD_MMC (1-bit on this
// board) run long sequential reads. Backed by a static buffer in
// handleGetPhoto — NOT the loopTask stack.
constexpr size_t HTTP_PHOTO_TX_CHUNK_SIZE = 16384;

// Hard ceiling on one bulk HTTP transfer (photo / perftest). The sync
// WebServer serves ONE connection at a time on loopTask, so a wedged client
// dribbling at kbit/s rates (hardware-observed: 34 KB in 45 s) starves every
// other request — capture POSTs included — for as long as its writes keep
// making token progress. Healthy transfers finish in a few seconds; anything
// hitting this ceiling is a diagnosis (logged as a short send), not a
// download worth saving.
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

constexpr char HTTP_CONTENT_TYPE_JPEG[] = "image/jpeg";

constexpr char SOFTAP_SSID[] = "baby";
constexpr char SOFTAP_PASSWORD[] = "babypassword";
constexpr uint8_t SOFTAP_CHANNEL = 1;
constexpr uint8_t SOFTAP_MAX_CLIENTS = 1;

// Inactivity window for an ESTABLISHED SoftAP. BLE is only the trigger that
// raises the AP, so the AP needs a lifetime of its own — a BLE central
// disconnect no longer tears it down (the phone is on the AP's subnet by then,
// hence off whatever network its BLE central shared). Reset by every HTTP
// request (noteActivity → noteHttpActivity → wifiManager::noteApActivity) and
// by AP station connect/disconnect events.
//
// Anchored on the same "last HTTP request" instant as IDLE_TIMEOUT_MS —
// lowering one without the other lets a joined-but-silent client hold the
// device awake for the difference. Override for an E2E build that wants to
// prove the timeout cheaply with `-DSOFTAP_IDLE_TIMEOUT_MS_DEFAULT=<ms>`
// (the macro is separate from the constant so `cfg::SOFTAP_IDLE_TIMEOUT_MS`
// stays a namespaced constant rather than expanding to `cfg::<number>`).
//
// Must comfortably exceed the app's worst-case SoftAP-join window (retry
// audit, 2026-08-11): the app retries the Android WifiNetworkSpecifier join
// up to 3 times on 'unavailable', each bounded by
// ui/src/constants/ble.ts SOFTAP_JOIN_TIMEOUT_MS (30 000 ms) plus a ~1-1.5 s
// inter-attempt delay — worst case 3*30000 + 2*1500 = 93 000 ms before any
// station even associates — followed by the post-join programmatic health
// probe (SOFTAP_JOINED_HEALTH_TIMEOUTS_MS + SOFTAP_JOINED_HEALTH_RETRY_
// DELAYS_MS = 20 000 + 10 000 = 30 000 ms). Summed flat that is 123 000 ms,
// which exceeded the old 120 000 ms default with NO margin (in fact a 3 s
// deficit) — the AP could idle-timeout while the app was still legitimately
// retrying. (In practice a real join attempt fires an AP station
// connect/disconnect event, which noteApActivity() uses to reset this
// deadline before the health probe even starts — but the primary timeout
// should not depend on that coincidence for its margin.) 160 000 ms restores
// a ~37 s / ~30% margin over the flat worst case.
#ifndef SOFTAP_IDLE_TIMEOUT_MS_DEFAULT
#define SOFTAP_IDLE_TIMEOUT_MS_DEFAULT 160000
#endif
constexpr uint32_t SOFTAP_IDLE_TIMEOUT_MS = SOFTAP_IDLE_TIMEOUT_MS_DEFAULT;

// AP-side station inactivity timeout. A client that vanishes without deauthing
// (battery pull, out of range, Android releasing a specifier network
// uncleanly) sits in the driver's station table for the IDF default of 300 s.
// With SOFTAP_MAX_CLIENTS=1 that ghost BLOCKS the real re-join, and because an
// associated station defers SOFTAP_IDLE_TIMEOUT_MS ("station is presence"), it
// also pins the AP up indefinitely. 60 s frees the slot well before the idle
// window closes, while a live-but-quiet phone keeps its slot (the driver
// probes the peer before evicting it).
constexpr uint16_t SOFTAP_STA_INACTIVE_TIMEOUT_S = 60;

// Flush window between "the AP must go down" and actually dropping the radio.
// httpServer::stop() DELETES the WebServer and with it the client socket, so an
// explicit POST /bluetooth teardown would otherwise race its own 200 OK
// to the phone. loop() keeps pumping handleClient() through this window, and
// deep sleep is held off for the same span afterwards so final ACKs/FINs get
// out. Deliberately staggered from SOFTAP_IDLE_TIMEOUT_MS rather than
// coincident with it.
constexpr uint32_t SOFTAP_TEARDOWN_GRACE_MS = 2000;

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
// staying on its prior transport (the requested kind). Colon concatenated by bleConnectivity::notifySwitch{,
// Failed}, matching the NETWORKS / TRANSPORT style.
constexpr char BLE_PAYLOAD_SWITCHING[] = "SWITCHING";
constexpr char BLE_PAYLOAD_SWITCH_FAILED[] = "SWITCH_FAILED";
// SWITCH:ble bounded wait for a BLE central to (re-)subscribe on the link the
// device advertises BESIDE its kept Wi-Fi transport (esp32_spec §4.3 /
// Amendment 7 / feature.md §2.3.1 R1 #2). Kept at the contract's ≤ 30 s cap
// so the app's client-side switch timeout can match (≥ this value). On
// timeout the device emits SWITCH_FAILED:ble and drops BLE again; Wi-Fi never
// went down, so the device is exactly where the switch started.
constexpr uint32_t BLE_SWITCH_WAIT_LINK_READY_MS = 30000;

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

// Tighter wait for the HTTP `POST /capture` path specifically. The wait runs
// INSIDE WebServer::handleClient() on loopTask, so for its whole duration no
// other TCP request is served and processSoftApLifetime() does not run — a
// wedged capture at the full 20 s budget also starves the app's 4 s status
// poll into a false AP-lost verdict. The app's own per-attempt budget is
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
