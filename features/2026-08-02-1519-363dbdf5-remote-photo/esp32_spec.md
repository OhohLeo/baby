---
id: 2026-08-02-1519-363dbdf5-remote-photo
title: Remote photo capture over BLE with HTTP preview
spec: esp32
status: agreed
objection_count: 0
created: 2026-08-02
---

# ESP32 Review — Remote photo capture over BLE with HTTP preview

## 1. Verdict

**Feasible on the ESP32-S3. No remaining objections.** Round 1 closed all three
blockers: the identifier is now a durable per-photo counter with defined reuse
and ceiling semantics, and the "fetch works with BLE disconnected" clause was
softened to "awake with Wi-Fi/HTTP up", which leaves the existing power policy
untouched. Nothing in the revised `feature.md` §2 or in the updated
`CAPTURE` commentary in `contracts/ble/gatt-profile.yaml` conflicts with the
hardware or with the current firmware structure.

- **No new hardware, no new pins.** Camera (fixed Freenove ESP32-S3 bus,
  `CameraReal.cpp`), SD_MMC (GPIO 38/39/40) and the shutter button (GPIO 0) are
  reused as-is. No GPIO conflict audit is needed because no pin assignment
  changes — see §4.10.
- **No new GATT surface.** `CAPTURE` is a new opcode on the existing Command
  characteristic `a1b2c3d4-1234-5678-9abc-def012345679`; `PHOTO:<id>` and
  `PHOTO_FAILED` are new tokens on the existing Status characteristic
  `a1b2c3d4-1234-5678-9abc-def01234567a`. Both on Baby Control
  `a1b2c3d4-1234-5678-9abc-def012345678`. No new characteristic, property or
  descriptor.
- **One new HTTP route** on the existing `WebServer(80)`: `GET /photos/{id}`.
- **Power.** A capture is the same short camera + SD burst the short-press path
  already performs; serving a JPEG is the same STA activity as `/upload`.
  Nothing approaches the 100 mA continuous ceiling.
- **Memory.** ~4 KB of new internal RAM at peak (§4.9) against the 512 KB
  per-feature budget. The JPEG frame buffer stays in PSRAM and the HTTP response
  is streamed off SD, so no image is ever held whole in internal RAM.

### Cross-check against `ui_spec.md` (status `agreed`, 0 objections)

No cross-domain blockers. The two sides agree on every wire detail I checked:
`PHOTO_ID_PATTERN = /^[0-9]{1,6}$/` matches the openapi path pattern and
`photoStore::parseId` (§4.2); the app emits `/photos/${id}` unpadded and accepts
a padded id, which is exactly the device's parse/emit split; `parsePhotoToken`
splits on the first `:`, matching the token this spec emits; and the app awaits
`StatusSubscription.ready` before writing `CAPTURE`, which pairs correctly with
the device's subscription gate (§4.5) — an unsubscribed central genuinely gets
nothing, so that wait is load-bearing rather than defensive.

Two device-side budget notes for the record, neither an objection:

- `PHOTO_CAPTURE_TIMEOUT_MS = 15_000` comfortably covers the device path. Worst
  case is a cold SD mount (3 × `SD_INIT_RETRY_DELAY_MS` = 600 ms of retries)
  plus a frame grab, JPEG encode and a ~500 KB SD write — low single-digit
  seconds. The one-time storage reconciliation scan (§4.2) is the only path that
  could approach the limit on a card holding thousands of photos, and it runs at
  most once per boot in a flash-erased-device scenario.
- `PHOTO_PREVIEW_TIMEOUT_MS = 20_000` covers the serve path. `realhw` captures
  at `FRAMESIZE_UXGA` (OV2640) and `realhw_ov3660` at `FRAMESIZE_QXGA`, giving
  roughly 250–500 KB per JPEG, bounded at 1 MiB by `cfg::MAX_JPEG_SIZE`. Even a
  worst-case 1 MiB at the degraded throughput seen under BLE coexistence stays
  inside 20 s. If a future sensor profile pushes typical sizes higher, the lever
  is `-DPHOTO_FRAMESIZE` per env, not the contract.

### Positions on the `feature.md` §5 questions (all now closed)

Unchanged from round 0 and now reflected in `feature.md` §5/§7: the empty state
is preferred over `GET /photos/latest`; `PHOTO_FAILED` stays a single opaque
token with the cause in the device log; unauthenticated `CAPTURE` is accepted
for this feature and tracked as follow-up in §7; large-photo transfer is
feasible within existing budgets.

## 2. Active Objections

None. All three round-0 objections were resolved by `feature.md` §2 / §6 — see
§3.

## 3. Resolved Objections

- Field: `Data Schema` → *Photo identifier* / *Behavior* → *Capture*
  Issue: the identifier was derived from `operationalBootCount` (one increment
  per boot), so several captures in one awake session overwrote the same file
  and re-announced the same id for different images.
  Resolution: `feature.md` §2 now pins *Uniqueness (NORMATIVE)* — a per-photo
  counter, a new identifier for every durably stored photo, never reused, never
  overwriting an existing file. Firmware drops the boot-count coupling; the new
  counter lives in `PhotoStore` (§4.2).
  Status: resolved

- Field: `Data Schema` → *Photo identifier* (lifetime, reuse, 6-digit ceiling)
  Issue: `RTC_DATA_ATTR` is zeroed by power loss, so ids restarted at 0 and
  silently re-pointed identifiers the app had persisted; behaviour at 999999
  was undefined and `%06ld` would have emitted an unfetchable 7-digit name.
  Resolution: `feature.md` §2 now pins *Durability (NORMATIVE)* (survives power
  loss, brown-out and hard reset, persistence mechanism owned by this spec) and
  *Ceiling (NORMATIVE)* (saturate at 999999, no wrap, further attempts refused
  as `PHOTO_FAILED` with a distinct log line). Implemented as an NVS-backed
  counter plus a storage reconciliation guard (§4.2).
  Status: resolved

- Field: `Behavior` → *App: fetching and preview*
  Issue: "fetching MUST work with BLE disconnected" was unimplementable — a BLE
  disconnect tears down Wi-Fi/HTTP/mDNS (`main.cpp:108-128`) and the inactivity
  deep-sleep timer is never reset by HTTP traffic.
  Resolution: `feature.md` §2 now requires only that the device be awake with
  its Wi-Fi/HTTP stack up, states explicitly that this feature does not change
  the power policy, and maps an unreachable device onto the existing no-Wi-Fi
  degraded preview state. Option (a) from the proposal; zero firmware change.
  Status: resolved

## 4. Implementation Plan

> All technical detail excluded from `feature.md` lives here. Constraints
> respected throughout: ≤512 KB RAM per feature, no >100 mA continuous draw,
> ESP32-WROOM-32-family compatible. Unity tests under `esp32-s3/tests/unit/`
> run **on target** (`pio test`, Arduino framework — see `platformio.ini`
> `test_dir = tests/unit`), so they may use `Preferences` and `SD_MMC` directly.

### 4.1 `esp32-s3/include/Config.h`

Add next to the existing `BLE_PAYLOAD_*` block and the NVS keys:

```cpp
// Status tokens (colon concatenated by the notify helpers, matching the
// NETWORKS / TRANSPORT / PREF style).
constexpr char BLE_PAYLOAD_PHOTO[] = "PHOTO";
constexpr char BLE_PAYLOAD_PHOTO_FAILED[] = "PHOTO_FAILED";

// Durable per-photo identifier counter (feature.md §2 Uniqueness/Durability).
// Its own NVS namespace so an erase of the Wi-Fi credentials never resets the
// photo counter (and vice versa). Key length is within the 15-char NVS limit.
constexpr char NVS_PHOTO_NAMESPACE[] = "photos";
constexpr char NVS_PHOTO_NEXT_ID_KEY[] = "next_id";

// Ceiling from feature.md §2 / openapi `^[0-9]{1,6}$`. Saturates, never wraps.
constexpr uint32_t PHOTO_ID_MAX = 999999;
constexpr size_t PHOTO_ID_MAX_DIGITS = 6;

constexpr char HTTP_CONTENT_TYPE_JPEG[] = "image/jpeg";
```

Do **not** add a `BLE_PAYLOAD_CAPTURE`: Command-side opcodes are matched by
string literal in the parser (the existing convention — only Status-side tokens
live in `cfg::`).

### 4.2 New `esp32-s3/lib/PhotoStore/PhotoStore.{h,cpp}`

Owns the identifier lifecycle. Split out of `Storage` so the pure validation is
testable without a card and the NVS work has one home.

```cpp
namespace photoStore {

// Reserve the next free identifier. False when the counter has saturated at
// cfg::PHOTO_ID_MAX (feature.md §2 Ceiling) — caller emits PHOTO_FAILED.
bool reserveId(uint32_t& outId);

// Persist `id + 1` as the next free identifier. Called ONLY after the JPEG is
// durably written, so a failed capture never burns an id.
bool commitId(uint32_t id);

// Pure: validate an HTTP path argument against `^[0-9]{1,6}$` and convert.
// Accepts zero padding ("000042" -> 42); rejects empty, non-digit, >6 digits.
bool parseId(const char* raw, uint32_t& outId);

// One-shot resync against the card when a reserved id collides with an
// existing file (NVS erased, or a card carrying photos moved between devices).
bool reconcileWithStorage();

}  // namespace photoStore
```

Behaviour:

- **Lazy load**, mirroring `ensureStrategyLoaded()` in `WifiManager.cpp:251`: a
  file-static `s_nextId` + `s_loaded`. First use opens
  `cfg::NVS_PHOTO_NAMESPACE` read-only via `Preferences` and reads
  `cfg::NVS_PHOTO_NEXT_ID_KEY` with default `0`.
- **`reserveId`** returns `false` (and logs `LOG_ERROR(TAG_CAM, ...)` naming the
  ceiling) when `s_nextId > cfg::PHOTO_ID_MAX`; otherwise writes `s_nextId` to
  `outId`. It does **not** persist — a reservation that never reaches durable
  storage must be reusable, otherwise a device that cannot write to SD would
  burn its whole id space on retries.
- **`commitId`** sets `s_nextId = id + 1` and `putUInt`s it. This ordering is
  what makes the identifier durable: the counter only advances once the file
  exists. One NVS write per stored photo is well inside NVS wear-levelling
  headroom (the same subsystem absorbs a Wi-Fi credential write per
  provisioning).
- **`parseId`** is pure — no Arduino `String`, no NVS — so it is trivially
  unit-testable and cannot allocate on the HTTP path. Reject `nullptr`, empty,
  length > `cfg::PHOTO_ID_MAX_DIGITS`, or any non-`isdigit` byte, then accumulate
  decimal digits. Leading zeros are accepted by construction, satisfying
  "a padded value MUST be accepted as equivalent".
- **`reconcileWithStorage`** opens `cfg::PHOTO_DIR` with `SD_MMC.open()`,
  iterates with `openNextFile()`, matches names of the shape `photo_<6 digits>.jpg`,
  tracks the maximum stem, then sets and persists `s_nextId = max + 1`. Guarded
  by a file-static `s_reconciled` so it runs **at most once per boot** and only
  on the collision path (§4.6) — never per request and never on the happy path.
  This is the deliberate answer to "never overwrite an existing file" surviving
  an NVS erase or a card swap, and it is why `GET /photos/latest` was still
  rejected: that would have made the scan per-request.

### 4.3 `esp32-s3/lib/Storage/Storage.{h,cpp}`

- Add `bool ensureMounted();` — idempotent mount. A file-static `s_mounted`
  flag; returns `true` immediately when already mounted, otherwise calls the
  existing `initStorage()` and records the result. Needed because the SD is now
  touched from two places (capture and the HTTP GET) and re-running
  `SD_MMC.begin()` per request is both slow and unnecessary.
- Add `bool isMounted();` — the flag alone, no side effect. Used by the `503`
  branch in §4.7 to distinguish "storage unavailable" from "photo absent".
- `initStorage()`, `saveFile()` and `ensureDir()` keep their current signatures
  and behaviour so `tests/unit/test_sd_card` stays green.

### 4.4 `esp32-s3/lib/BleConnectivity/BleCommandParser.{h,cpp}`

- Add `CommandType::CAPTURE` to the enum, positioned after `SET_PREF` and before
  `UNKNOWN`.
- Add an **exact-match** branch in the existing ladder, alongside `START_AP` /
  `SCAN_WIFI` / `STATUS` / `GET_PREF`:

  ```cpp
  } else if (input == "CAPTURE") {
      result.type = CommandType::CAPTURE;
  ```

  Exact match is what implements "a `CAPTURE` carrying a trailing argument is
  malformed and MUST be ignored (logged, no notify)": `CAPTURE:1` matches no
  branch, falls through to `CommandType::UNKNOWN`, and the existing
  `LOG_WARNING(TAG_BLE, "Unknown command: %s", ...)` at
  `BleCommandParser.cpp:52` is the required log with no notify. **Do not** add a
  `startsWith("CAPTURE")` branch — that would silently accept the malformed
  form.

### 4.5 `esp32-s3/lib/BleConnectivity/BleConnectivity.{h,cpp}`

- Add `void notifyPhoto(uint32_t id)` → `notifyStatus(String(cfg::BLE_PAYLOAD_PHOTO)
  + ":" + String(id))`. `String(uint32_t)` renders unpadded decimal, which is the
  canonical wire form ("MUST NOT be produced" padded).
- Add `void notifyPhotoFailed()` → `notifyStatus(cfg::BLE_PAYLOAD_PHOTO_FAILED)`.
- Add `bool isStatusSubscribed()` — a file-static `s_statusSubscribed` set in
  `StatusCharCallbacks::onSubscribe` (`BleConnectivity.cpp:153`, `subValue != 0`)
  and cleared in `ServerCallbacks::onDisconnect` (`:112`) next to the existing
  `linkReadyEmitted = false`. Today `notifyStatus()` calls `notify()` whenever
  `pStatusChar` exists; the contract wants fire-and-forget with *no* emission
  when nobody is subscribed, and §4.6 gates on this accessor rather than
  changing `notifyStatus()` (which other callers rely on).

### 4.6 `esp32-s3/src/main.cpp`

**Deferred-capture state**, mirroring the existing `ShutdownRequest` /
`PendingWifiOp` pattern (`main.cpp:44-92`):

```cpp
// Set from the NimBLE host task (GATT write callback), consumed on loop().
// Camera + SD work must NOT run on the host task — its stack is 8 KB
// (CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE) and already carries ~1 KB of logger
// frames. Funnelling every capture through loop() also makes "capture attempts
// are serialised" structural rather than mutex-based.
static volatile bool s_captureRequested = false;
static volatile bool s_captureInFlight = false;
```

**`handleBleCommand` — new case:**

```cpp
case bleCommandParser::CommandType::CAPTURE:
    if (s_captureInFlight || s_captureRequested) {
        LOG_WARNING(TAG_CAM, "CAPTURE ignored — capture already in flight");
    } else {
        LOG_INFO(TAG_BLE, "CAPTURE command queued");
        s_captureRequested = true;
    }
    break;
```

`lastActivityMs = millis()` is already applied at the top of `handleBleCommand`
(`main.cpp:420`), so "CAPTURE resets the inactivity timer" needs no extra code,
and the existing `LongPressWindow → PhotoWake` promotion applies to it like any
other opcode.

**Refactor `capturePhoto()` (`main.cpp:593`) into two functions:**

```cpp
// Reserve -> capture -> store -> commit. Returns true and sets `outId` only
// when the JPEG is durably on the card.
static bool capturePhotoToStorage(uint32_t& outId);

// The single entry point for both triggers: performs the attempt and emits
// EXACTLY ONE Status notification, and only when a central is subscribed.
static void runCaptureAttempt();
```

`capturePhotoToStorage()` steps, in order:

1. `storage::ensureMounted()` — on failure `LOG_ERROR(TAG_STRG, "SD init failed")`
   (keep the existing message; `tests/e2e` and the `missing_sd_boot` scenario
   match it) and return `false`.
2. First successful mount only: `logger::start()` under `#if LOG_ENABLE_FILE`,
   guarded by a file-static `s_loggerFileStarted`. **This guard is new and
   required** — today `logger::start()` runs once because `capturePhoto()` ran
   once per boot; with N captures per session an unguarded call would re-start
   file logging on every shutter.
3. `photoStore::reserveId(id)` — on failure (ceiling) log and return `false`.
4. `deepsleep::generateFilename(filename.data(), filename.size(), static_cast<int32_t>(id))`
   — the formatter is unchanged (`DeepSleep.cpp:8`, `photo_%06ld.jpg` under
   `cfg::PHOTO_DIR`); it is simply fed the photo id instead of
   `operationalBootCount`. Ids are ≤ 999999 so the `int32_t` parameter and the
   6-digit field are both exact. `operationalBootCount` keeps its unrelated
   `[BOOT]` logging role and its `RTC_DATA_ATTR` storage.
5. Collision guard: `if (SD_MMC.exists(filename))` → `LOG_WARNING(TAG_CAM,
   "Photo id %u collides with an existing file — reconciling", id)`, call
   `photoStore::reconcileWithStorage()`, re-`reserveId` and re-generate the name
   **once**. If it still collides, return `false`. This is what enforces
   "never overwritten" across an NVS erase or a card swap.
6. `camera::capture()` — on `!result.valid` log and return `false`.
7. `storage::saveFile(filename.data(), result.data, result.length)` — on failure
   log and return `false`.
8. `camera::release()` on **every** path that reached step 6, then
   `photoStore::commitId(id)`, `outId = id`, and the existing
   `LOG_INFO(TAG_CAM, "[SAVED] %s (%zu bytes)", ...)`. Return `true`.

`runCaptureAttempt()`:

```cpp
s_captureInFlight = true;
uint32_t id = 0;
const bool ok = capturePhotoToStorage(id);
if (bleConnectivity::isCentralConnected() && bleConnectivity::isStatusSubscribed()) {
    ok ? bleConnectivity::notifyPhoto(id) : bleConnectivity::notifyPhotoFailed();
}
s_captureInFlight = false;
```

Exactly one notification per attempt, emitted only after the durable write, and
nothing at all when no central is subscribed — the three behavioural MUSTs in
one place. Nothing is queued or replayed.

**`processPendingCapture()`**, drained from `loop()`:

```cpp
static void processPendingCapture() {
    if (!s_captureRequested) return;
    s_captureRequested = false;
    runCaptureAttempt();
}
```

Call it in `loop()` **after** `processPendingPref()` and **before** the
`s_shutdownRequest` switch. Rationale: a capture blocks `loop()` for one to
three seconds, so it must not sit ahead of `httpServer::handleClient()` or
`processPendingWifiOp()` in the same tick; and it must run before the
shutdown/idle-timeout checks so a just-queued capture is never raced by deep
sleep. The stall is harmless to the Wi-Fi FSM (`pollConnect()` is deadline-based
against a 60 s budget) and to an in-flight HTTP download (TCP simply pauses).

**Button path:** in `handleButtonWhileAwake()` (`main.cpp:831`) replace
`capturePhoto()` with `runCaptureAttempt()`. The short-press behaviour, the
`LOG_INFO(TAG_SYS, "Short press: capturing photo")` line and the
`LongPressWindow → PhotoWake` promotion are otherwise unchanged; the notify is
the only addition, and it self-suppresses when nobody is subscribed.

**Wokwi path:** the diverged `while (true)` loop in `setup()` (`main.cpp:740`)
also calls `capturePhoto()` — switch it to `runCaptureAttempt()`. The
simulation has no real central, so `isStatusSubscribed()` is false and the sim
behaves exactly as today apart from the id source.

### 4.7 `esp32-s3/lib/HttpServer/HttpServer.cpp`

Add `#include <uri/UriBraces.h>`, `#include "PhotoStore.h"` and
`#include "DeepSleep.h"`, then register in `httpServer::start()` **before** the
`onNotFound` catch-all:

```cpp
pServer->on(UriBraces("/photos/{}"), HTTP_GET, handleGetPhoto);
pServer->on("/photos", HTTP_GET, handleGetPhotoNoId);   // -> 400
pServer->on("/photos/", HTTP_GET, handleGetPhotoNoId);  // -> 400
```

`UriBraces` is the only way this `WebServer` class expresses a path parameter;
the two literal registrations exist because an empty identifier is specified as
`400`, not `404`, and a brace pattern does not reliably capture the empty
segment. `enableCORS(true)` is already set in `start()` (`HttpServer.cpp:146`)
and applies to the new route, which the Expo web build needs.

`handleGetPhoto()`:

1. `const String raw = pServer->pathArg(0);`
2. `uint32_t id; if (!photoStore::parseId(raw.c_str(), id))` →
   `400 application/json {"error":"invalid photo id"}`. Covers non-numeric,
   empty and >6-digit forms in one check.
3. `if (!storage::ensureMounted())` →
   `503 application/json {"error":"storage unavailable"}`. Ordered **after**
   validation so a malformed id is `400` even when the card is missing, matching
   the contract table.
4. `std::array<char, cfg::FILENAME_BUF_SIZE> path{};`
   `deepsleep::generateFilename(path.data(), path.size(), static_cast<int32_t>(id));`
   — the same formatter the capture path uses, so `PHOTO:42` ⇄ `GET /photos/42`
   ⇄ `/photos/photo_000042.jpg` is one code path rather than two that must agree.
5. `if (!SD_MMC.exists(path.data()))` →
   `404 application/json {"error":"photo not found"}`.
6. `File file = SD_MMC.open(path.data(), FILE_READ); if (!file)` →
   `503` (the card is mounted but the read failed — a storage fault, not a
   missing photo).
7. `const size_t sent = pServer->streamFile(file, cfg::HTTP_CONTENT_TYPE_JPEG);`
   then `file.close();`. `streamFile()` calls `setContentLength(file.size())`
   internally, which is what satisfies "200 responses MUST advertise the payload
   length", and it pushes the body in `WebServer`-sized chunks so the JPEG is
   never buffered whole. If `sent != file.size()`, log
   `LOG_WARNING(TAG_HTTP, "Photo %u short send (%zu/%zu)", ...)` — the response
   is already committed, so this is diagnostics only.

Error bodies use the shared `Error` shape (`{"error":"<message>"}`) exactly like
the existing `handleNotFound` / `handlePutPrefs` branches. `507` is deliberately
never emitted here — this route only reads.

### 4.8 GATT / HTTP surface (exact)

| Surface | Identifier | Direction | Added |
| --- | --- | --- | --- |
| Service Baby Control | `a1b2c3d4-1234-5678-9abc-def012345678` | — | nothing |
| Command (WRITE) | `a1b2c3d4-1234-5678-9abc-def012345679` | app→device | opcode `CAPTURE` |
| Status (NOTIFY) | `a1b2c3d4-1234-5678-9abc-def01234567a` | device→app | tokens `PHOTO:<id>`, `PHOTO_FAILED` |
| HTTP | `GET /photos/{id}` | app→device | `200 image/jpeg` / `400` / `404` / `503` |

Log Control, Log Stream, mDNS and every existing route are untouched.

### 4.9 Data & memory (RAM footprint)

- Deferred-capture state: two `volatile bool` — 2 B.
- `PhotoStore` statics: `uint32_t s_nextId` + three `bool` — 8 B, plus a
  transient `Preferences` object (~32 B on its caller's frame) per NVS access.
- Capture path: unchanged. The frame buffer is allocated by `esp_camera` in
  **PSRAM** (`CameraReal.cpp:77`, `fb_count = 1`), bounded by
  `cfg::MAX_JPEG_SIZE` (1 MiB real / 4 KiB sim) and returned by
  `camera::release()`.
- Filename scratch: `std::array<char, cfg::FILENAME_BUF_SIZE>` — 32 B on the
  `loop()` frame, and another on the HTTP handler frame.
- `GET /photos/{id}`: one `SD_MMC` `File` handle plus the `WebServer` send
  buffer — ≈2–3 KB internal RAM, transient, freed when the handler returns.
- `reconcileWithStorage()`: one `File` directory handle plus one 32-byte name
  buffer reused per entry; no accumulating list.
- **Total new internal RAM ≈ 4 KB peak** — ≪ the 512 KB per-feature budget.
  Flash/`.rodata` growth is a handful of string constants.

### 4.10 Pin configuration

No change. Camera bus (XCLK 15, SCCB 4/5, D0–D7 on 11/9/8/10/12/18/17/16,
VSYNC 6, HREF 7, PCLK 13), SD_MMC (CMD 38, CLK 39, D0 40), button (GPIO 0,
`INPUT_PULLUP`, RTC-capable for EXT1) and the RGB LED (48/47/21 on LEDC
channels 4/5/6) all keep their current assignments. No new peripheral, so no
new conflict surface — the existing audit in the RGB-LED feature still holds.

### 4.11 Execution flow

**App-triggered capture (success):**

1. App writes `CAPTURE` to Command `…5679`.
2. `CommandCallbackHandler::onWrite` → `handleBleCommand` (NimBLE host task):
   `rgbLed::flashCommand()`, `lastActivityMs = millis()`, parse → `CAPTURE`.
3. Not already in flight → `s_captureRequested = true`. The callback returns
   immediately; no camera or SD work on the host task.
4. Next `loop()` tick: `processPendingCapture()` → `runCaptureAttempt()`.
5. `ensureMounted()` → `reserveId(42)` → `generateFilename` →
   `/photos/photo_000042.jpg` → `SD_MMC.exists()` false → `camera::capture()` →
   `storage::saveFile()` → `camera::release()` → `commitId(42)` persists `43`.
6. Central connected **and** subscribed → `notifyPhoto(42)` emits `PHOTO:42`.
7. App fetches `GET /photos/42` → `parseId("42")` → `exists()` → `streamFile()`
   → `200 image/jpeg` with `Content-Length`.

**Burst:** a second `CAPTURE` arriving between steps 3 and 6 sees
`s_captureRequested || s_captureInFlight` and is dropped with a WARNING. The
first attempt's single notify is the reply for the whole burst.

**Button-triggered:** `handleButtonWhileAwake()` classifies a short press and
calls `runCaptureAttempt()` directly on `loop()` — same steps 5–6. With no
subscriber, step 6 emits nothing and nothing is queued; the photo is still
stored.

**Failure:** any of `ensureMounted`, `reserveId` (ceiling), `camera::capture`,
`saveFile`, or the double collision returns `false` → one `PHOTO_FAILED`, no id
burned, no crash, `loop()` continues normally.

### 4.12 Tests

New Unity suite **`esp32-s3/tests/unit/test_photo_store/test_photo_store.cpp`**:

- `parseId`: `"0"`→0, `"42"`→42, `"000042"`→42 (padding accepted), `"999999"`→
  999999; rejects `""`, `nullptr`, `"abc"`, `"4a2"`, `"1000000"` (7 digits),
  `"-1"`, `" 42"`.
- Round-trip: `parseId` → `deepsleep::generateFilename` yields
  `/photos/photo_000042.jpg` for both `"42"` and `"000042"` — the acceptance
  criterion `PHOTO:42 ⇄ GET /photos/42 ⇄ photo_000042.jpg` as one assertion.
- Counter lifecycle against real NVS: `reserveId` twice without `commitId`
  returns the **same** id (a failed attempt burns nothing); `commitId(n)` makes
  the next `reserveId` return `n + 1`; the value survives a `Preferences`
  close/reopen. `setUp`/`tearDown` save and restore the pre-existing
  `next_id` so the suite cannot clobber a real device's counter.
- Ceiling: seed `next_id = cfg::PHOTO_ID_MAX`, assert `reserveId` succeeds once
  with 999999, then `commitId` → the following `reserveId` returns `false`
  (saturated, no wrap).

Extend **`esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`**:

- `testParseCaptureCommand`: `"CAPTURE"` → `CommandType::CAPTURE` with empty
  `ssid`/`password`/`value`.
- `testParseCaptureWithArgumentIsUnknown`: `"CAPTURE:1"` and `"CAPTURE "` →
  `CommandType::UNKNOWN` (the malformed-is-ignored rule).

Extend **`esp32-s3/tests/unit/test_http_server/test_http_server.cpp`**: the
existing suite only covers start/stop lifecycle, so add
`testHttpServerStartRegistersPhotoRoute` asserting `isRunning()` after a start
that now registers the photo routes (the request-level behaviour is covered by
E2E in §6, which has a real TCP client).

`test_photo_store` needs no `test_ignore` entry: `parseId` is pure and the
counter uses NVS, both available in the `wokwi` env.

After implementation run `./test.sh all` (build + lint) and `./test.sh e2e`, and
record the outcomes in
`features/2026-08-02-1519-363dbdf5-remote-photo/negotiation.log` as `tested:` /
`e2e_tested:` lines.

## 5. Commit Plan

> Ordered atomic Conventional Commits, each ≤50 characters. Every commit leaves
> the tree buildable (`pio run`) and the existing suite green; new coverage
> lands last. Foundation first (constants → counter → storage helper), then the
> two transports, then tests.

1. **`feat(esp32): add photo id and token constants`**
   - Files: `esp32-s3/include/Config.h`
   - Add `BLE_PAYLOAD_PHOTO`, `BLE_PAYLOAD_PHOTO_FAILED`, the
     `NVS_PHOTO_NAMESPACE` / `NVS_PHOTO_NEXT_ID_KEY` pair, `PHOTO_ID_MAX`,
     `PHOTO_ID_MAX_DIGITS` and `HTTP_CONTENT_TYPE_JPEG`. Pure addition, no
     consumer yet.

2. **`feat(esp32): add PhotoStore durable id counter`**
   - Files: `esp32-s3/lib/PhotoStore/PhotoStore.{h,cpp}` (new)
   - NVS-backed `reserveId` / `commitId` (commit only after durable storage, so
     a failed capture burns no id), the pure `parseId` validator, and the
     one-shot `reconcileWithStorage()` directory resync. Saturates at
     `PHOTO_ID_MAX` with no wrap. No call sites yet.

3. **`feat(esp32): add idempotent storage mount helper`**
   - Files: `esp32-s3/lib/Storage/Storage.{h,cpp}`
   - Add `ensureMounted()` / `isMounted()` over a static flag; leave
     `initStorage`, `saveFile` and `ensureDir` untouched so `test_sd_card`
     stays green.

4. **`feat(esp32): parse CAPTURE in BleCommandParser`**
   - Files: `esp32-s3/lib/BleConnectivity/BleCommandParser.{h,cpp}`
   - Add `CommandType::CAPTURE` and the exact-match `input == "CAPTURE"`
     branch. `CAPTURE:1` deliberately falls through to `UNKNOWN`, which already
     logs a warning and emits nothing.

5. **`feat(esp32): add photo status notify helpers`**
   - Files: `esp32-s3/lib/BleConnectivity/BleConnectivity.{h,cpp}`
   - Add `notifyPhoto(uint32_t)` (unpadded decimal after the colon),
     `notifyPhotoFailed()`, and `isStatusSubscribed()` tracked from
     `onSubscribe` / cleared on `onDisconnect`.

6. **`feat(esp32): capture photo on CAPTURE command`**
   - Files: `esp32-s3/src/main.cpp`
   - Split `capturePhoto()` into `capturePhotoToStorage()` +
     `runCaptureAttempt()`; add the deferred `s_captureRequested` /
     `s_captureInFlight` pair and `processPendingCapture()` in `loop()`; wire
     the `CAPTURE` case; switch the button path and the Wokwi loop to
     `runCaptureAttempt()`; guard the one-shot `logger::start()`. This is the
     commit where BLE capture and the button notification go live.

7. **`feat(esp32): serve GET /photos/{id} as JPEG`**
   - Files: `esp32-s3/lib/HttpServer/HttpServer.cpp`
   - Register `UriBraces("/photos/{}")` plus the two literal no-id routes;
     validate with `photoStore::parseId`, resolve with
     `deepsleep::generateFilename`, and answer `200` via `streamFile()` (which
     supplies `Content-Length`), `400` / `404` / `503` with the shared `Error`
     body.

8. **`test(esp32): cover photo id lifecycle`**
   - Files: `esp32-s3/tests/unit/test_photo_store/test_photo_store.cpp` (new)
   - `parseId` accept/reject matrix including the padded form, the
     id→filename round trip, reserve/commit semantics against real NVS with
     save-and-restore, and the 999999 saturation case.

9. **`test(esp32): cover CAPTURE opcode parsing`**
   - Files: `esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`,
     `esp32-s3/tests/unit/test_http_server/test_http_server.cpp`
   - `"CAPTURE"` → `CommandType::CAPTURE`; `"CAPTURE:1"` / `"CAPTURE "` →
     `UNKNOWN`; the HTTP server still starts cleanly with the photo routes
     registered.

## 6. E2E Test Plan

> Wokwi scenarios under `esp32-s3/tests/e2e/`, organised by user journey. BLE
> tests use the existing `bleak_conftest.py` harness, as
> `02_nominal_capture/test_ping_pong_round_trip.py` already does. Serial
> assertions quote log lines that exist in the tree today or are introduced by
> §4.6/§4.7. Run `./test.sh e2e`.

### 01_system_ready/test_photo_route_registered.py
- **User Story**: With Wi-Fi up, the device exposes the photo route so the app
  can fetch previews.
- **Steps**: boot → wait-serial "Connectivity mode active" → bring Wi-Fi up via
  the existing provisioning path → wait-serial "HTTP server started on port 80".
- **Assertions**: `GET /photos/0` returns `404` with an `application/json` body
  matching `{"error": ...}` — proving the route is registered and reached the
  photo handler rather than the `handleNotFound` catch-all.

### 02_nominal_capture/test_ble_capture_notifies_photo_id.py
- **User Story**: The user taps capture in the app; the device takes a photo and
  reports its identifier.
- **Steps**: boot → connect BLE central → subscribe to Status `…567a` →
  wait-serial "LINK_READY" → write `CAPTURE` to Command `…5679` → wait for one
  Status notification.
- **Assertions**: exactly **one** notification matching `^PHOTO:[0-9]{1,6}$`;
  serial shows "CAPTURE command queued" then `[SAVED] /photos/photo_<NNNNNN>.jpg`;
  the padded stem equals the unpadded notified id; no `PHOTO_FAILED`.

### 02_nominal_capture/test_button_press_notifies_subscribed_central.py
- **User Story**: A photo taken with the physical button still reaches the app.
- **Steps**: boot → connect + subscribe BLE central → press btn1 200 ms → wait
  for a Status notification.
- **Assertions**: one `PHOTO:<id>`; serial shows "Short press: capturing photo"
  then `[SAVED]`; the id matches the saved stem.

### 02_nominal_capture/test_http_get_photo_round_trip.py
- **User Story**: The announced identifier fetches the actual JPEG.
- **Steps**: capture over BLE, then `GET /photos/<id>` at the device IP.
- **Assertions**: `200`; `Content-Type: image/jpeg`; `Content-Length` present,
  non-zero and equal to the received byte count; body starts with the JPEG SOI
  marker `FF D8` and ends with `FF D9`.

### 02_nominal_capture/test_photo_ids_are_unique_per_capture.py
- **User Story**: Two photos in one session are two distinct, both-fetchable
  photos — the round-1 O-1 regression guard.
- **Steps**: boot → connect + subscribe → `CAPTURE`, await notify, `CAPTURE`
  again, await notify.
- **Assertions**: two notifications with **different** ids; both
  `GET /photos/<id>` return `200`; two distinct files exist under `/photos`;
  neither response is byte-identical to a stale overwrite of the other.

### 02_nominal_capture/test_capture_resets_idle_timer.py
- **User Story**: Using capture keeps the device awake, like every other opcode.
- **Steps**: boot → connect BLE → wait ~2/3 of `IDLE_TIMEOUT_MS` → write
  `CAPTURE` → wait past the original deadline.
- **Assertions**: no `GOING_TO_SLEEP` before the new deadline; serial shows the
  capture between the two checkpoints.

### 03_robustness_and_limits/test_capture_without_sd_reports_failure.py
- **User Story**: A capture that cannot be stored fails loudly but harmlessly.
- **Steps**: boot with `diagram_no_sd.json` → connect + subscribe → `CAPTURE`.
- **Assertions**: exactly one `PHOTO_FAILED`, no `PHOTO:` token; serial shows
  "SD init failed"; the device stays responsive — a following `PING` still
  answers `PONG`.

### 03_robustness_and_limits/test_capture_burst_is_serialised.py
- **User Story**: Impatient double-taps produce neither duplicate photos nor
  duplicate notifications.
- **Steps**: boot → connect + subscribe → write `CAPTURE` three times back to
  back → collect notifications for 10 s.
- **Assertions**: exactly **one** Status notification; serial logs the two
  drops as "CAPTURE ignored — capture already in flight"; exactly one new file
  under `/photos`.

### 03_robustness_and_limits/test_capture_with_argument_is_ignored.py
- **User Story**: A malformed opcode is ignored rather than acted on.
- **Steps**: boot → connect + subscribe → write `CAPTURE:1` → wait 5 s.
- **Assertions**: **no** Status notification of any kind; serial logs "Unknown
  command: CAPTURE:1"; no new file under `/photos`.

### 03_robustness_and_limits/test_photo_id_validation.py
- **User Story**: Bad or unknown identifiers get the right HTTP status codes.
- **Steps**: with Wi-Fi up, `GET` `/photos/abc`, `/photos/1234567`, `/photos/`,
  `/photos/999998`, and `/photos/000042` after capturing id 42.
- **Assertions**: `400` for `abc`, the 7-digit id and the empty id; `404` for
  the well-formed but absent `999998`; `000042` returns the same bytes as
  `/photos/42`, proving padded-equivalence on the HTTP path.

### 03_robustness_and_limits/test_capture_no_subscriber_still_stores.py
- **User Story**: A button capture with nobody listening still keeps the photo.
- **Steps**: boot with no BLE central → press btn1 200 ms → connect a central
  afterwards and listen for 5 s.
- **Assertions**: serial shows `[SAVED]`; **no** replayed `PHOTO:<id>` reaches
  the late subscriber (fire-and-forget, nothing queued).

## 7. Examples

Reference examples under `esp32-s3/examples/` that ground the implementation:

- **`esp32-s3/examples/arduino-esp32/libraries/WebServer/examples/PathArgServer/PathArgServer.ino`**
  — the canonical templated-path registration for the `WebServer` class the
  firmware already uses: `#include <uri/UriBraces.h>` (line 7), then
  `server.on(UriBraces("/users/{}"), ...)` (line 40) and `server.pathArg(0)`
  (line 41). Exactly the shape `GET /photos/{id}` needs; without `UriBraces` the
  existing literal `server.on("/health", ...)` style cannot express a path
  parameter and every photo request would fall into `handleNotFound()`
  (`HttpServer.cpp:152`).
- **`esp32-s3/examples/arduino-esp32/libraries/WebServer/examples/SDWebServer/SDWebServer.ino`**
  — serving a file straight off the card with
  `server.streamFile(dataFile, dataType)` (line 104, compared against
  `dataFile.size()` to detect a short send) behind an `SD.exists()` pre-check
  (line 173) that maps to the `404` branch. `streamFile()` is what supplies the
  contract-mandated `Content-Length`, and it streams in chunks so a 500 KB JPEG
  never lands in internal RAM.
- **`esp32-s3/examples/arduino-esp32/libraries/WebServer/examples/ChunkWriting/ChunkWriting.ino`**
  — the chunked-transfer alternative, listed deliberately as the pattern to
  **avoid**: chunked encoding omits `Content-Length`, breaking the "MUST
  advertise the payload length" clause and the app's ability to reject a
  truncated body.
- **`esp32-s3/examples/arduino-esp32/libraries/SD_MMC/examples/SDMMC_Test/SDMMC_Test.ino`**
  — `SD_MMC` mount, `exists()`, and the `openNextFile()` directory-walk pattern
  behind both the `404`-vs-`503` distinction and
  `photoStore::reconcileWithStorage()`.
- **`esp32-s3/examples/Esp32-OV3660-Camera/OV3660_Camera.ino`**
  — minimal OV3660 capture reference matching the sensor profile in
  `CameraReal.cpp` (`FRAMESIZE_QXGA`, quality 10, `CAMERA_FB_IN_PSRAM`), useful
  for sanity-checking the JPEG sizes behind the transfer-budget note in §1.
- **`esp32-s3/examples/Esp32-CamWebsocket/WebSocket_Stream_Async.ino`**
  — capture-then-persist-then-serve on one device (camera + filesystem + HTTP),
  the same three-way resource contention this feature introduces. Reference
  only: no streaming and no WebSocket is added here.
