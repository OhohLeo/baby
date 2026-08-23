---
id: 2026-08-22-2355-855c85cb-fast-photo-preview
title: Fast photo preview — show a picture in under a second
spec: esp32
status: agreed
objection_count: 0
created: 2026-08-23
---

# ESP32 Review — Fast photo preview

## 1. Verdict

**Feasible on the ESP32-S3. No remaining objections.** Round 1 closed all
three: the one-second promise is now scoped to the reference module with the
higher-resolution variant explicitly best-effort (O-1); §2 affirms that both
levels are derived from the same captured frame rather than relaxing it, which
is the resolution I asked for (O-2); and §2 now permits the device to keep its
own derived files, bounded by "must never outlive the photo they were derived
from" (O-3). The shape of the feature — a second, much smaller JPEG under the
same photo identifier, served from RAM or from a small file on the card — fits
the hardware with no new pin, no new peripheral and no new dependency.

Round 1 also added three clauses that are **not** free on the device side, each
of which produced concrete work rather than a note: the same-aspect-ratio
guarantee (§4.4, guarded in `chooseScale()` rather than assumed), the
"never outlive the photo" bound (§4.9 tier 2 is now gated on the photo
existing, and §4.8.5 reverses my earlier decision not to reap orphans), and
"substitution must be detectable" (§4.9, and confirmed below).

Rulings on the three mechanism points I was asked to decide, up front:

- **(A) Preview mechanism — I rule for the software downscale
  (`jpg2rgb565` + `fmt2jpg_cb`) as PRIMARY, and against the second sensor grab.**
  The "~50–80 ms, zero CPU" claim for the sensor grab counts one QVGA frame
  period and nothing else. Once the SCCB register bank, the settle frames and
  the AE/AWB re-convergence are counted it is **220–425 ms** to a *usable*
  preview, and the restore to UXGA/QXGA costs a further **300–1000 ms** that
  has to be paid before the next capture can be archived correctly. Aggregate
  Core-1 occupancy per capture is **520–1425 ms** against **275–540 ms** for
  the software path on `realhw` — so it is not faster, it puts the *archive*
  (the one thing this feature promises not to touch) at risk of a wrong
  exposure, and it breaks the cross-fade the feature exists to deliver. Full
  arithmetic in §4.5. It stays fully specified behind a build flag with a
  measurable trigger (§4.6), because I would rather be proved wrong by a bench
  number than by an argument.
- **(B) Persist the preview to SD — accepted, with one change.** Thumbs go to
  **`/thumbs/photo_<NNNNNN>.jpg`**, not `/photos/photo_<NNNNNN>_thumb.jpg`.
  The co-located form is *safe* — I confirmed the reconciliation scan's
  `strlen(base) == 16` + `photo_` prefix + `.jpg` suffix filter at
  `esp32-s3/lib/PhotoStore/PhotoStore.cpp:127,136-137` skips a 22-character
  thumb name, so id reconciliation is not corrupted — but it doubles the
  directory entry count in the one directory that gets linearly scanned
  (`PhotoStore.cpp:116-149`), and that scan is already the slowest thing in the
  capture path on a card holding thousands of photos. A separate directory
  costs one `ensureDir()` and makes the scan interaction *structurally* zero
  instead of filter-dependent. §4.8, and the stale-thumb correctness hazard
  nobody has raised yet is in §4.8.4.
- **(C) `public, max-age=31536000, immutable` — rejected.** The concern raised
  is correct and I would add a second one. Photo ids are unique per
  *(device, NVS epoch, card)*, not globally: `PhotoStore` seeds `next_id` from
  NVS and from a scan of the card (`PhotoStore.cpp:150-160`), so an NVS erase
  or a card swap restarts ids and `/photos/0` becomes a genuinely different
  image — which a client holding an `immutable` entry would keep serving for a
  year with no revalidation and no recovery short of clearing app data. And
  `public` authorises shared caches to store a baby photo taken on a private
  device; `private` is the only correct directive here. My ruling is §4.2.3:
  **full tier keeps `no-cache` unchanged; preview tier gets a bounded
  `private, max-age`.**

  *Round 1 — `@main` proposed 300 s over my 60 s. Adopted, no objection.* I
  have no concrete failure that 60 prevents and 300 does not: both windows have
  the identical failure mode (a client that does not revalidate during the
  window), and the event that triggers it — an NVS erase or a card swap
  reissuing an id — requires physical access plus a reboot in every case I can
  construct, so the difference is four minutes of exposure on a path that is
  already rare. `@main`'s re-open argument is the stronger one: a user
  switching screens and back is usually past 60 s, so the shorter TTL bought
  almost nothing against the acceptance criterion it exists to serve.

  What I will add is the device-side half `@main` cannot legislate: **300 s is
  the client's window, not the device's.** §4.4 clears the PSRAM preview cache
  on `photoStore::reconcileWithStorage()` (the exact signal that ids have been
  reissued) and on `capture::resumeAfterMsc()` (the exact moment the card may
  have changed under us), so the *device* never serves a stale preview at all —
  and any client that does revalidate inside the window gets the truth
  immediately. Residual risk after that: a web client with no app-managed cache
  can show a stale preview for up to five minutes after a card swap. Accepted,
  and it is bounded, self-healing and requires no user action.

With those settled, the rest is clean:

- **No new hardware, no new pins.** Camera bus, SD_MMC (38/39/40, 1-bit),
  button (GPIO 0) and the RGB LED (48/47/21) keep their assignments — §4.12.
- **No new dependency.** `jpg2rgb565()` / `fmt2jpg_cb()`
  (`img_converters.h:63,44`) and `jpg_scale_t` (`esp_jpg_decode.h:26-32`) are
  already linked through `esp32-camera`.
- **No BLE surface change**, and `POST /capture` keeps its request *and*
  response shape, so BLE↔HTTP capture parity holds by construction.
- **One additive HTTP change**: an optional `size` query parameter on the
  existing `GET /photos/{id}`. No new route.
- **Capture latency does not regress.** §4.7 orders both the preview
  generation *and* the thumb write strictly after the result is published to
  both transports, so `POST /capture` and `PHOTO:<id>` land at the same ~390 ms
  they land at today.
- **Memory.** ≈16 KB (`realhw`) / ≈19 KB (`realhw_ov3660`) of transient
  *internal* RAM at peak against the 512 KB per-feature budget — 3–4 %. Images
  live in PSRAM: ≤158 KB / ≤197 KB new out of 8 MB, with **no large transient
  allocation anywhere in the design** (§4.11).
- **Power.** No new radio time, no new sensor time under the primary
  mechanism, one ~10 KB SD write per capture. Nowhere near the 100 mA ceiling.
- **Security.** No secret introduced, stored or logged. Thumbs carry the same
  content as photos already on the card and inherit its (unencrypted) exposure
  — no new class of data leaves the device.

### The load-bearing measurement, honestly

`jpg2rgb565()` funnels into `esp_jpg_decode()` → tjpgd. tjpgd's `scale`
argument reduces the *output*, not the *input*: every MCU of the source is
still Huffman-decoded and dequantised. Only at scale 1/8 does tjpgd skip the
IDCT entirely (it emits the DC coefficient alone), which is the single
meaningful CPU saving available and the reason §4.4 picks it.

Block arithmetic at 4:2:2 (what the OV2640/OV3660 emit), 4 blocks per 16×8 MCU:

| Env | Source | MCUs | Blocks | Est. `jpg2rgb565` @ 1/8 | @ 1/4 |
| --- | --- | --- | --- | --- | --- |
| `realhw` (OV2640) | UXGA 1600×1200 | 15,000 | 60,000 | **~250–350 ms** | ~450–600 ms |
| `realhw_ov3660` | QXGA 2048×1536 | 24,576 | 98,304 | **~400–500 ms** | ~700–900 ms |

Calibration: tjpgd on a 240 MHz Xtensa runs at roughly 2–4 Mpx/s on a
quality-10 baseline stream; UXGA is 1.92 Mpx, QXGA 3.15 Mpx. The 1/8 column
removes the IDCT (~35–45 % of per-block cost). `fmt2jpg_cb` adds ~25 ms
(200×150) / ~40 ms (256×192). PSRAM traffic is negligible — ~400 KB read
sequentially plus 60–98 KB written is ≈15 ms at octal bandwidth. These are
estimates, and §4.10 adds the `[PREVIEW]` serial line that turns them into
measurements on the first bench run.

### Two things I checked and rejected

- **`POST /capture` returning the preview inline** (base64 or multipart) saves
  one round trip. Rejected: it breaks BLE parity (the BLE path cannot carry
  image bytes and the contract keeps the two triggers equivalent), inflates a
  JSON response the app parses on the UI thread, and saves ~40 ms of a ~900 ms
  budget.
- **Regenerating a missing thumb on demand inside the HTTP handler.** Rejected
  in §4.9 — it would put a 500 KB SD read plus a 300–500 ms decode inside
  `WebServer::handleClient()` on loopTask, per request, on a server that
  handles one connection at a time.

### Note for `@main` — the transfer time may not be a photo-size problem

The 2–6 s transfer baseline works out to 0.7–1.1 Mbit/s, which is very poor for
an ESP32-S3 SoftAP. lwIP's baked-in `SND_BUF` is ~5.7 KB
(`HttpServer.cpp:32-38`, not overridable from `build_flags` with the prebuilt
arduino-esp32 libs); at a 50 ms round trip that alone caps a single TCP stream
at 5.7 KB / 50 ms ≈ 0.9 Mbit/s — the observed figure, almost exactly. If that
is what is happening, this feature treats a symptom: the preview arrives fast
because it is small, but the *full* photo stays slow forever.
`GET /perftest?bytes=262144` (already in the firmware, RAM-source, no SD)
settles it in one run. Out of scope here; carried in Suggestions.

## 2. Active Objections

None. All three round-0 objections were closed by `feature.md` §2 / §4 / §6 —
see §3. Two round-1 clauses landed with them and are implemented rather than
contested: the same-aspect-ratio guarantee (§4.4) and the detectable-substitution
rule (§4.9).

## 3. Resolved Objections

- Field: `§4 Acceptance Criteria` → bullet 1 ("a recognisable picture is on
  screen in under a second")
  Issue: unachievable on `realhw_ov3660` and marginal on `realhw`. Measured
  baseline plus estimates: capture to durable commit 390 ms
  (`ui/tests/e2e/android/flows/wifi-ap-photo.yaml:66-74`) + preview production
  275–540 ms (`realhw`) / 440–740 ms (`realhw_ov3660`) + preview transfer
  80–150 ms at the measured 0.7–1.1 Mbit/s + app decode and paint = 0.75–1.1 s
  and 0.9–1.4 s respectively, from the tap. No device-side lever removes the
  entropy decode.
  Resolution: `feature.md` §4 now asserts the one-second promise **on the
  reference camera module only** and states the higher-resolution variant as
  explicitly best-effort ("materially faster than today, but the one-second
  promise is not asserted there"), with the reasoning recorded in §6.5. That is
  the scoping my proposal asked for, expressed without numeric constants —
  correctly, since `feature.md` carries none by precedent. The per-env figures
  and the device-side budget stay here: **the device begins sending the preview
  within 600 ms of the photo being stored on `realhw`, 900 ms on
  `realhw_ov3660`**, asserted from the `[PREVIEW]` serial line by §6's
  `test_preview_time_to_first_picture.py`, which also records the measured
  end-to-end figure as an `e2e_tested:` line.
  Status: resolved

- Field: `§2 Shared Contract` → *Data Schema* ("Both levels are ordinary JPEG
  images of the same scene") and §1
  Issue: the wording forbade the second-sensor-grab mechanism only by
  inference, while that mechanism was simultaneously being proposed as the
  primary one. A second grab is a frame from a different instant with
  independently re-converged exposure and white balance, so the cross-fade
  §4 requires would show both a subject jump and a luminance step.
  Resolution: `feature.md` §2 now reads "derived from the same captured frame …
  it must show the same instant, at the same exposure and colour balance, as
  the full photo it previews", and §6.1 records that the guarantee was
  **affirmed rather than relaxed** — option (a) from my proposal, which is also
  the faster mechanism (§4.5). §3 of `feature.md` now carries the rejection of
  the second exposure explicitly, so the shortcut cannot be reintroduced
  without a contract change. The sensor grab remains specified in §4.5 behind
  `-DPHOTO_PREVIEW_SENSOR_GRAB=1` and its four-part bench gate (§4.6), of which
  criterion 4 is now "amend §2", i.e. unreachable without reopening this.
  Status: resolved

- Field: `§2 Shared Contract` → *Data Schema* ("Archived files, their naming,
  and the photo identifier are unchanged")
  Issue: §2 was silent on whether the device could write anything else to the
  card, while §4.8 needs to persist ~10 KB of derived data per photo.
  Resolution: `feature.md` §2 now permits additional derived files explicitly,
  "must not be mistaken for archived photos, and must never outlive the photo
  they were derived from", with the reasoning in §6.3 naming the exact hazard
  I raised in §4.8.4 (a deleted photo's leftover served as the preview of a
  later photo reusing its identifier). The separate `/thumbs/` directory
  satisfies "must not be mistaken for archived photos" structurally.
  **This clause is stronger than the guard I proposed and changed the design**:
  remove-before-write alone only covers the case where the id is *recaptured*.
  "Never outlive" also covers the case where it is not, so §4.9 tier 2 is now
  gated on the photo existing and §4.8.5 reaps the orphan on discovery —
  reversing my round-0 decision to leave orphans in place. See §4.8.5.
  Status: resolved


## 4. Implementation Plan

> All technical detail excluded from `feature.md` lives here. Constraints
> respected throughout: ≤512 KB RAM per feature, no >100 mA continuous draw.
> Unity tests under `esp32-s3/tests/unit/` run **on target** (`pio test`,
> `test_dir = tests/unit`).
>
> §4.8 assumes O-3 lands. §4.5 is specified but **not built** unless O-2 is
> resolved the other way and §4.6's bench criterion is met.

### 4.1 Files touched

| File | Change |
| --- | --- |
| `esp32-s3/include/Config.h` | preview constants + build-flag knobs (§4.3) |
| `esp32-s3/lib/PreviewStore/PreviewStore.{h,cpp}` | **new** — sizing, decode, encode, pinned LRU (§4.4) |
| `esp32-s3/lib/CameraHandler/CameraMock.cpp` | real 64×48 mock frame so the sim can exercise the path (§4.13) |
| `esp32-s3/src/CaptureService.{h,cpp}` | post-report preview + thumb write ordering (§4.7) |
| `esp32-s3/src/main.cpp` | `previewStore::init()` in `setup()` |
| `esp32-s3/lib/Storage/Storage.cpp` | `ensureDir(cfg::PREVIEW_DIR)` on mount |
| `esp32-s3/lib/HttpServer/HttpServer.cpp` | `size` branch, three-tier lookup, `sendPreview()` (§4.9) |
| `contracts/http/openapi.yaml` | **owned by `@main`** — the delta in §4.2 |

### 4.2 Contract delta (`contracts/http/openapi.yaml`) — owned by `@main`

Additive and backward compatible.

**4.2.1 New optional query parameter on `/photos/{id}`:**

```yaml
- name: size
  in: query
  required: false
  description: >-
    Level of detail. `full` (the default, and what a client that omits the
    parameter receives) returns the archived JPEG unchanged. `preview` returns
    a much smaller JPEG of the SAME captured frame when the device has one;
    when it does not, the device serves the FULL photo with 200 — never an
    error. Unrecognised values are treated as `full`.
  schema:
    type: string
    enum: [full, preview]
    default: full
```

**4.2.2 ETag** — the description gains the tier distinction. Full tier keeps
`"p<id>-<size>"` **byte-for-byte as today**, so client caches populated before
this feature stay valid; preview tier is `"p<id>-p-<size>"`. The `-p-` infix
cannot occur in the full form, so the two can never collide. This is the
"cache validator must distinguish the two levels" clause of §2.

**4.2.3 Cache-Control — the ruling on point (C).**

| Tier | Directive | Why |
| --- | --- | --- |
| `full` | `no-cache` (unchanged) | Zero-risk revalidation of a 250–500 KB body via a ~100-byte 304. No reason to touch it. |
| `preview` | `private, max-age=300` | A re-open inside five minutes costs **no round trip at all**, which is the strongest form of "a photo already received is shown again without going back to the device"; staleness is capped at five minutes and self-heals with no user action. Round-1 ruling by `@main` over my original 60 s — see §1(C); the device-side cache invalidation in §4.4 is what makes the longer window safe. |

`public, max-age=31536000, immutable` is **rejected** on three grounds:

1. **Ids are not globally immutable.** `photoStore::reserveId()` seeds from NVS
   and, on collision, from a scan of the card (`PhotoStore.cpp:150-160`). An
   NVS erase, a flash-erase reflash, or moving the card to another device
   restarts ids, and `/photos/0` then denotes a different image. `immutable`
   instructs the client never to revalidate, so it would serve the wrong photo
   for a year, and the device has no channel to invalidate a cache it cannot
   reach. `max-age=300` bounds the same failure to five minutes, and §4.4's
   cache invalidation on `reconcileWithStorage()` / `resumeAfterMsc()` means
   the *device* never serves a stale preview even inside that window.
2. **`public` is wrong for this device.** It authorises shared/intermediary
   caches to store the body. These are photos of a child on a private SoftAP
   or household LAN; `private` is the only correct directive, and it costs
   nothing.
3. **It is the wrong layer for the requirement.** "Re-opening a photo already
   seen shows it immediately" is a `ui_spec.md` requirement satisfied by the
   app's own cache, which survives the network being gone entirely. HTTP cache
   directives are a latency optimisation on top, not the mechanism.

Option (ii) from the proposal — content-addressed URLs carrying the validator
— is also rejected: the app learns only `PHOTO:<id>` over BLE and only `{"id"}`
from `POST /capture`, so it could not construct such a URL without an extra
request, and it would break "a photo has one identity and two representations".

**4.2.4 New response header on `200` and `304`:**

```yaml
X-Photo-Size:
  description: >-
    Which level of detail this response actually carries, `full` or `preview`.
    Present on EVERY 200 and 304 of this endpoint, on both levels — a client
    needs it to confirm `preview` as much as to detect `full`. A client that
    asked for `preview` and reads `full` has been served the substitution and
    can skip its own full-resolution follow-up. An ABSENT header MUST be read
    as `full`: firmware that predates this feature ignores the query parameter
    and sends no header, which is the same substitution.
  schema: { type: string, enum: [full, preview] }
```

This is the mechanism for `feature.md` §2's "that substitution must be
detectable by the client". `@main` ruled `X-Photo-Size` over `ui_spec.md`'s
`X-Image-Tier` in round 1; confirmed and implemented — it matches the
contract's own vocabulary (`?size=`, values `full`/`preview`), where "tier" is
a word the contract does not otherwise use. The device emits it on **both**
levels and on **304 as well as 200** (§4.9), so `X-Photo-Size !== "preview"`
— treating absent as `full` — is a complete and rollout-safe test for the
substitution, with no Content-Length heuristic anywhere.

**4.2.5 No `Vary` header.** The representation varies on a query parameter, not
a request header, so the tiers are already distinct cache keys.

**4.2.6 `POST /capture`, `400`/`404`/`503`:** unchanged, and unreachable
*because of* this feature — every preview miss degrades to the full path, which
produces exactly today's status codes.

### 4.3 `esp32-s3/include/Config.h`

```cpp
constexpr char HTTP_ARG_PHOTO_SIZE[] = "size";
constexpr char HTTP_PHOTO_SIZE_FULL[] = "full";
constexpr char HTTP_PHOTO_SIZE_PREVIEW[] = "preview";
constexpr char HTTP_HEADER_PHOTO_SIZE[] = "X-Photo-Size";
// Round-1 ruling (@main): 300 s, not 60. The window is the CLIENT's; the
// device never serves a stale preview because the cache is dropped on
// reconcileWithStorage() and on resumeAfterMsc() — see §4.4 clearAll().
constexpr char HTTP_PREVIEW_CACHE_CONTROL[] = "private, max-age=300";  // §4.2.3

// Derived-data directory, deliberately NOT cfg::PHOTO_DIR. Keeping thumbs out
// of /photos means photoStore::reconcileWithStorage() — which linearly walks
// every entry of that directory (PhotoStore.cpp:116-149) — sees exactly the
// same entry count it sees today. Co-locating would be SAFE (its
// strlen(base)==16 filter skips a 22-char thumb name) but would double the
// cost of the one scan that already worries about a card with thousands of
// photos. See esp32_spec.md §1(B).
constexpr char PREVIEW_DIR[] = "/thumbs";

// Bounded wait in GET /photos/{id}?size=preview for a preview the Core-1 task
// is still producing for THIS id. Runs inside WebServer::handleClient() on
// loopTask, so it stalls every other TCP request for its duration — the same
// trade handleHttpCaptureRequest already makes, at a quarter of the budget.
// On expiry the handler serves the full photo rather than erroring.
constexpr uint32_t HTTP_PREVIEW_WAIT_TIMEOUT_MS = 1500;
```

Build-flag knobs, so the detail level and cache depth are adjustable per
environment without editing code (`feature.md` §5):

```cpp
// Smallest acceptable preview width in pixels. PreviewStore picks the LARGEST
// tjpgd scale (1/8, 1/4, 1/2, 1/1) whose output width still reaches this, so
// one number drives every sensor profile:
//   UXGA 1600 -> 1/8 -> 200x150     QXGA 2048 -> 1/8 -> 256x192
// Raising it to 320 selects 1/4 on both: ~1.6x the decode time (the IDCT is
// skipped ENTIRELY at 1/8) and 4x the RGB565 buffer (§4.11). Measure first.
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

// Recent previews kept in PSRAM. With §4.8's SD thumbs this is a LATENCY
// cache, not a correctness one — a miss costs a ~10 KB SD read, not a 500 KB
// transfer — so 3 is generous.
#ifndef PHOTO_PREVIEW_CACHE_SLOTS
#define PHOTO_PREVIEW_CACHE_SLOTS 3
#endif
constexpr size_t PREVIEW_CACHE_SLOTS = PHOTO_PREVIEW_CACHE_SLOTS;

// 0 = software downscale from the archived frame (DEFAULT, §4.4).
// 1 = second sensor grab (§4.5) — requires the feature.md §2 amendment in O-2
// and the §4.6 bench criterion to have been met. Do not flip this blind.
#ifndef PHOTO_PREVIEW_SENSOR_GRAB
#define PHOTO_PREVIEW_SENSOR_GRAB 0
#endif

// Write a copy of each preview to cfg::PREVIEW_DIR (§4.8). 0 disables SD
// persistence and leaves the PSRAM cache as the only tier — the fallback if
// O-3 is resolved against carrying derived data on the card.
#ifndef PHOTO_PREVIEW_PERSIST
#define PHOTO_PREVIEW_PERSIST 1
#endif

// Maximum permitted aspect-ratio drift between the full photo and its preview,
// in parts per thousand. feature.md §2 requires the two levels to share an
// aspect ratio so the swap cannot change the shape of the picture; integer
// division by the tjpgd scale is exact for both shipping framesizes but not in
// general, so chooseScale() enforces this rather than assuming it (§4.4).
constexpr uint32_t PREVIEW_ASPECT_TOLERANCE_PPT = 5;

// Hard ceiling on one encoded preview. At 200x150 / quality 70 the encoder
// lands at 6-12 KB; 32 KB is a fence against a pathological high-entropy
// frame, not a working size. Exceeding it aborts the encode and leaves the
// photo preview-less (served full) rather than eating PSRAM and card space.
constexpr size_t PREVIEW_MAX_BYTES = 32768;

// Largest RGB565 intermediate PreviewStore will place in INTERNAL RAM when no
// PSRAM is available (the `wokwi` env). Real-hardware sizes (60-98 KB) are far
// above this, so a board with PSRAM missing or mis-strapped skips the preview
// instead of exhausting the internal heap.
constexpr size_t PREVIEW_INTERNAL_FALLBACK_MAX = 8192;

// Bounded acquisition for the PreviewStore metadata mutex. Only ever held
// across pointer bookkeeping — never across a decode, an SD op or a socket
// write — so a contended take means something is genuinely wrong.
constexpr uint32_t PREVIEW_LOCK_TIMEOUT_MS = 200;
```

### 4.4 PRIMARY mechanism — software downscale

New `esp32-s3/lib/PreviewStore/PreviewStore.{h,cpp}`. In `lib/`, not `src/`:
`HttpServer` is a library and cannot reference `src/` (the same reason
`PhotoStore` lives there), and the pure helpers must link into `pio test`.

```cpp
namespace previewStore {

// A pinned reference to a cached preview. While `valid`, `data` is guaranteed
// alive: the slot cannot be evicted or overwritten until release() is called.
struct Handle {
    const uint8_t* data = nullptr;
    size_t len = 0;
    uint32_t id = 0;
    int slot = -1;
    bool valid = false;
};

// PURE. Read width/height from a baseline JPEG's SOF0/SOF1 marker by walking
// the segment chain. False on a truncated stream, a missing SOF, or a
// progressive stream (SOF2 — tjpgd cannot decode it either, so refusing here
// keeps the failure in one place).
bool jpegDimensions(const uint8_t* jpeg, size_t len, uint16_t& w, uint16_t& h);

// PURE. Largest jpg_scale_t whose output width still reaches
// cfg::PREVIEW_MIN_WIDTH *and* whose integer-divided output preserves the
// source aspect ratio to within cfg::PREVIEW_ASPECT_TOLERANCE_PPT — see the
// aspect-ratio note below. JPG_SCALE_NONE when no scale qualifies.
jpg_scale_t chooseScale(uint16_t srcWidth, uint16_t srcHeight);

// PURE. "/thumbs/photo_%06lu.jpg" into a caller buffer.
void thumbPath(char* out, size_t outLen, uint32_t id);

void init();  // create the metadata mutex; setup(), single-threaded stage

// Drop every cached preview. Called when the id space may have been reissued
// (photoStore::reconcileWithStorage) or the card may have changed underneath
// us (capture::resumeAfterMsc) — see §4.4 "Cache invalidation".
void clearAll();

// CORE 1 ONLY. Decode -> downscale -> re-encode -> insert into the PSRAM LRU.
// Returns false and logs on any failure; false simply means this photo has no
// cached preview and will be served from SD or full.
bool generate(uint32_t id, const uint8_t* jpeg, size_t len);

// CORE 1 ONLY. Write the freshly generated preview to cfg::PREVIEW_DIR (§4.8).
bool persist(uint32_t id);

// CORE 0. Pin and return the cached preview for `id`, or an invalid Handle.
Handle acquire(uint32_t id);
void release(Handle& h);

// CORE 0. Load a thumb from SD into a free/LRU slot and pin it (§4.9 tier 2).
Handle acquireFromStorage(uint32_t id);

// CORE 0. True while Core 1 is mid-generate for exactly this id.
bool isGenerating(uint32_t id);
// CORE 0. Bounded, watchdog-fed poll until `id` is no longer generating.
bool waitFor(uint32_t id, uint32_t timeoutMs);

}  // namespace previewStore
```

Internal state:

```cpp
struct Slot {
    uint32_t id = 0;
    uint8_t* buf = nullptr;   // PSRAM, cfg::PREVIEW_MAX_BYTES, allocated lazily
    size_t len = 0;           // 0 = empty OR mid-fill — not a claim guard, see below
    uint32_t lastUsed = 0;    // millis() at last acquire/insert — LRU key
    uint8_t pins = 0;         // never evict or overwrite while non-zero
    bool filling = false;     // claimed and being written right now, lock released
};
Slot s_slots[cfg::PREVIEW_CACHE_SLOTS];
SemaphoreHandle_t s_lock = nullptr;
uint8_t* s_rgb = nullptr;     // RGB565 intermediate, allocated ONCE, retained
size_t s_rgbCap = 0;
volatile uint32_t s_generatingId = 0;  // 0 = idle; written Core 1, read Core 0
```

**Locking, precisely.** `s_lock` guards the `Slot` array *only*, and is never
held across a decode, an encode, an SD operation or a socket write. That leaves
two spans unprotected by the mutex, and they need two *different* mechanisms:
a **pin** keeps a buffer alive while a reader streams from it, and a
**reservation** keeps a second writer out while a writer fills it.

- `acquire()` takes the lock, finds the id, `++pins`, refreshes `lastUsed`,
  drops the lock, returns the raw pointer. The pointer stays valid because
  nothing ever frees or overwrites a slot with `pins != 0`.
- `generate()` / `acquireFromStorage()` take the lock only to *claim* a slot
  and again to *commit* `{id, len}`; the fill itself happens with the lock
  released. The claim scan skips any slot that is pinned **or** filling, and
  prefers: the slot already holding this id, then an empty one, then the oldest
  `lastUsed`. If nothing qualifies it logs
  `[PREVIEW] cache full — every slot pinned or filling` and gives up.
- `release()` takes the lock and `--pins`.

**Why `len == 0` is not the claim guard** (corrected after implementation —
this was a real, reachable race, not a theoretical one). An *empty* slot and a
*half-filled* one both carry `len == 0`, so they are indistinguishable to the
claim scan. With only that sentinel, a Core-0 `acquireFromStorage(N-1)` could
claim the very slot a Core-1 `generate(N)` was already writing into, and both
would write the same PSRAM buffer — one corrupt preview, no error anywhere.
This is an ordinary interleaving, not a corner case: it is exactly what happens
when the app asks for an older photo's preview while the newest is still being
produced.

So a claimed slot is marked `filling = true` under the mutex, and the flag —
not `len` — is what excludes a second writer. `len == 0` still does useful work
on the *reader* side: a concurrent `acquire()` for that id misses cleanly
rather than returning a half-written buffer.

**`filling` is released by RAII, never by discipline.** There are several exits
between a claim and its commit (encode failure, size-cap overflow, a short SD
read, a failed commit), and a leaked reservation is invisible — the slot is
simply never reused again, so the cache silently degrades one entry at a time.
A `SlotFill` guard therefore owns the claim: `commitSlot()` clears `filling` on
success and the caller calls `fill.keep()`; on every other path the destructor
runs `abandonSlot()`, which clears `filling` and returns the slot to empty.

`clearAll()` skips a slot that is filling rather than resetting it: its owner is
about to commit into a slot nothing can match yet, and a preview being derived
from the photo *right now* is not stale by definition.

The sync `WebServer` serves one connection at a time on loopTask, so at most
one slot is ever pinned — a property, not an assumption the code relies on. The
`filling` flag makes no such assumption: it is correct for any number of
concurrent writers.

**`generate(id, jpeg, len)`, on the Core-1 `photo_capture` task:**

1. `jpegDimensions(...)` — false ⇒ `[PREVIEW] no SOF marker`, return false.
2. `scale = chooseScale(w, h); pw = w >> scale; ph = h >> scale;`
   **Allocate** from the MCU-aligned dimensions (`((w+15) & ~15) >> scale`,
   `((h+7) & ~7) >> scale`) but **encode** at exactly `pw × ph`. tjpgd's writer
   emits whole MCU rows, so sizing the buffer to the exact pixel count is the
   classic one-row overrun on a non-multiple-of-16 mode; encoding at the padded
   size would instead bake the padding into the image and change its shape.
   UXGA and QXGA are already aligned so neither bites today — this is for the
   next framesize someone sets.
3. `ensureRgbBuffer(pw * ph * 2)` — lazily
   `heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)`, falling back to
   `heap_caps_malloc(n, MALLOC_CAP_8BIT)` **only when
   `n <= cfg::PREVIEW_INTERNAL_FALLBACK_MAX`**, so the PSRAM-less `wokwi` build
   works on the small mock frame while real hardware never attempts a 60 KB
   internal allocation. Allocated once, **never freed** (§4.11).
4. `s_generatingId = id`, set through an RAII guard that clears it on **every**
   return path — a leaked value costs an HTTP client the whole
   `HTTP_PREVIEW_WAIT_TIMEOUT_MS`, so this is not left to discipline.
5. `jpg2rgb565(jpeg, len, s_rgb, scale)`, timed.
6. Claim a slot — marks it `filling = true` and hands the claim to a
   `SlotFill` guard (§4.3). None available ⇒ return false.
7. `fmt2jpg_cb(s_rgb, pw*ph*2, pw, ph, PIXFORMAT_RGB565,
   cfg::PREVIEW_JPEG_QUALITY, appendCb, &ctx)` where `appendCb` appends into
   the claimed slot's PSRAM buffer and returns a short count once
   `PREVIEW_MAX_BYTES` would be exceeded, which aborts the encoder.
8. Commit `{id, len}` under the lock (which clears `filling`), then
   `fill.keep()`; log `[PREVIEW]` (§4.10). Any earlier exit lets `~SlotFill`
   return the slot to the free pool.

**Aspect ratio — `feature.md` §2, round 1.** The contract now requires both
levels to share an aspect ratio so the swap cannot change the shape of the
picture. tjpgd divides both axes by the same power of two, so the property
holds *exactly* whenever the source width and height are both multiples of the
chosen divisor — which both shipping profiles are: 1600×1200 → 200×150 and
2048×1536 → 256×192 are 4:3 to the bit. It does **not** hold in general, and a
future `PHOTO_FRAMESIZE` could quietly introduce a mode where it fails. So the
guarantee is enforced rather than assumed: `chooseScale()` takes both
dimensions and refuses any scale whose divided ratio drifts too far, falling
back to the next smaller scale and ultimately to `JPG_SCALE_NONE`.

**The drift measure (corrected after implementation).** What matters is the
*relative* error in the aspect ratio, which is

```
| pw/ph - w/h |     | pw*h - ph*w |
---------------  =  ---------------
      w/h                w*ph
```

so the test is `|pw*h - ph*w| * 1000 <= PREVIEW_ASPECT_TOLERANCE_PPT * w * ph`.
Normalising by `w*h` instead — as an earlier draft of this section did — is
roughly `h/ph` times too lenient, i.e. **8× too lenient at 1/8 scale**, which
would let through exactly the modes the guard exists to catch.

Worked example, and the one §4.15 tests: **1600×967**. At 1/8 that gives
200×120, moving the ratio 1.6546 → 1.6667 — a drift of
`|200*967 - 120*1600| / (1600*120) = 1400/192000` = **7.3 ppt**, past the 5 ppt
tolerance, so 1/8 is refused. At 1/4 it gives 400×241, a drift of
`1200/385600` = **3.1 ppt**, which passes — so `chooseScale(1600, 967)` returns
`JPG_SCALE_4X`. (An earlier draft cited 1284×968 as the hostile case at "0.6 %";
that is wrong twice over — the real drift there is 3.1 ppt, which *passes* a
5 ppt tolerance, so a test built on it would have asserted the opposite of the
rule.)

Costs two integer multiplies at capture time and makes a silent layout-shift
regression impossible. Asserted in §4.15 and by §6's
`test_preview_matches_full_exposure.py`, which compares the two tiers' declared
dimensions as well as their pixels.

**Cache invalidation — the device-side half of the 300 s TTL (§1(C), §4.2.3).**
`clearAll()` drops every slot (respecting pins: a pinned slot is marked
`id = 0, len = 0` so it is never *matched* again, and its buffer is reclaimed
when the last reader releases it). It is called from exactly two places, each
being a signal that a cached preview may no longer correspond to its id:

- `photoStore::reconcileWithStorage()` — this fires precisely when the id space
  has been reissued after an NVS erase or a card swap, which is the *only*
  event that can make a cached preview point at the wrong photo.
- `capture::resumeAfterMsc()` — a USB host has just had write access to the
  card, so photos may have been deleted or replaced under us. This is also what
  keeps a tier-1 hit from outliving a photo deleted over MSC, which
  `feature.md` §2's "must never outlive the photo they were derived from"
  requires and which the tier-2 gate in §4.9 cannot cover on its own.

**Why `fmt2jpg_cb` and not `fmt2jpg`.** `fmt2jpg()` allocates the output buffer
itself and documents "You MUST free the pointer once you are done with it"
(`img_converters.h:63-70`). This function has four post-encode exits (size cap,
slot-commit failure, abort-on-pending-capture, success) and each would have to
remember the `free()`. `fmt2jpg_cb` removes the callee allocation entirely: the
bytes land in a buffer we already own, there is nothing to free, and the size
cap is enforced *during* the encode instead of after it. If a future change
does reach for `fmt2jpg`, wrap it immediately in
`std::unique_ptr<uint8_t, decltype(&free)>` — `_malloc` in `to_jpg.cpp` tries
internal RAM first and falls back to PSRAM, and plain `free()` is correct for
both.

**Colour-order check for the bench.** `jpg2rgb565()` and the RGB565 reader in
`fmt2jpg*` have disagreed on byte order in some esp32-camera revisions, showing
up as swapped red and blue. §6 asserts JPEG structure only, so this must be
eyeballed once on the bench; the fix if needed is a `uint16_t` byte-swap pass
over `s_rgb` (~2 ms at these sizes), logged as an `issue:` line.

### 4.5 ALTERNATIVE mechanism — second sensor grab (specified, not selected)

Assessed against the four points raised, with the numbers the "~50–80 ms, zero
CPU" claim does not include.

**4.5.1 Settle frames — what `esp_camera_fb_get()` actually returns.**
`config.grab_mode` is left at 0 by the zero-init at `CameraReal.cpp:53`, i.e.
`CAMERA_GRAB_WHEN_EMPTY`, and `fb_count = 1`. So a grab starts the DMA and
returns the *next complete frame boundary* — it does not return a stale frame,
but it also does not know the sensor is mid-reconfiguration. Cost breakdown for
a switch to QVGA at XCLK 20 MHz:

| Step | Cost |
| --- | --- |
| `ov2640_set_framesize` SCCB bank write (~15–30 regs @ 100 kHz) | 10–25 ms |
| First complete frame after the switch (lands mid-frame ⇒ up to 2 QVGA periods @ ~35–40 ms) | 70–80 ms |
| AEC/AGC/AWB re-convergence after a window change (~4–8 frames) | 140–320 ms |
| **Total to a *usable* preview** | **220–425 ms** |
| Total if AE convergence is skipped (visibly wrong brightness — see 4.5.4) | 80–105 ms |

So **~50–80 ms is one QVGA frame period and nothing else**. The defensible
number is **220–425 ms**, or 80–105 ms for a frame you would not want to show.

**4.5.2 Restore penalty — it lands on the archive, not the preview.**
Restoring to UXGA/QXGA runs the same sequence at the big framesize: 10–25 ms of
registers, and UXGA JPEG at 20 MHz XCLK runs ~5–7 fps, so **140–200 ms per
frame**. Two frames to a clean one is 280–400 ms; AE re-convergence at the new
window is another 3–5 frames, i.e. **420–1000 ms** before the sensor produces a
correctly exposed full-resolution frame again.

That cost cannot be avoided, only placed:

- Pay it **eagerly**, right after the preview grab and before the Core-1 task
  idles: the next capture is clean, but Core 1 is occupied for a further
  300–1000 ms, during which a back-to-back capture is queued behind it — worse
  than the software path's 300–500 ms.
- Pay it **lazily**, at the next capture: the hot path grows by 300–1000 ms,
  which regresses the one thing §4.7 exists to protect.
- Pay it **not at all**: the next archived photo is captured at the wrong
  exposure. Unacceptable — the archive is the product.

Aggregate Core-1 occupancy per capture: **520–1425 ms** (sensor grab) against
**275–540 ms** (software, `realhw`). The sensor grab is not the cheap option.

**4.5.3 Temporal mismatch.** The preview becomes a frame from ~300–500 ms after
the archived one. This is O-2, raised formally. It is not a nuance: at a metre,
a baby's hand moves several centimetres in 300 ms, and the app is specified to
cross-fade one image into the other.

**4.5.4 Exposure / AWB re-convergence — cross-domain, for `ui_spec.md`.**
A resolution change restarts the AE and AWB loops, so even a fully settled
preview is exposed and white-balanced independently of the archived frame.
Ambient light does not have to change for the two to differ by a visible step
in brightness and colour temperature; window-size changes alone shift the AE
metering area. The app cross-fading preview → full would then show **exactly
the flicker this feature exists to eliminate**, and it would show it on every
photo rather than occasionally. `@ui` should be told that under the primary
mechanism (§4.4) the two representations are pixel-for-pixel the same exposure
of the same instant — so a straight cross-fade is safe and a colour-matching
step is unnecessary — and that this guarantee would be lost if O-2 is resolved
in favour of the second grab.

**4.5.5 One more risk nobody has raised.** With `fb_count = 1` the driver's
framebuffer is sized from the configured framesize; a runtime framesize change
therefore involves the driver releasing and re-obtaining a PSRAM buffer of a
different size. On a fragmented PSRAM heap the restore allocation (~384 KB
UXGA / ~630 KB QXGA) can fail, and a failed restore leaves the camera unable to
produce full-resolution frames until reboot. §4.11's "no large transient PSRAM
allocation" rule is what keeps that heap clean, and if this mechanism is ever
enabled a failed restore must be treated as fatal (`LOG_ERROR` + refuse further
captures) rather than allowed to archive QVGA frames. A capture request
arriving inside the QVGA window must likewise be refused, not served.

**4.5.6 If enabled** (`-DPHOTO_PREVIEW_SENSOR_GRAB=1`): after
`camera::release()` on the archive frame, `esp_camera_sensor_get()` →
`set_framesize(FRAMESIZE_QVGA)` → discard 2 frames → grab → keep the JPEG
verbatim (no decode, no encode, no RGB565 buffer) → `set_framesize(PHOTO_FRAMESIZE)`
→ discard 2 frames. Emits `[PREVIEW-SG]` instead of `[PREVIEW]` (§4.10).

### 4.6 Bench criterion for choosing between them

Both paths are instrumented (§4.10) so this is decided by measurement, not
argument. Capture 10 photos on the target env and read the serial lines.

**Adopt the sensor grab only if ALL FOUR hold:**

| # | Criterion | Instrument |
| --- | --- | --- |
| 1 | median usable-preview time < 200 ms | `[PREVIEW-SG] … total <N> ms` |
| 2 | the next capture's `Short press → [SAVED]` delta grows by < 50 ms vs the recorded pre-feature baseline | serial timestamps, as §6's `test_capture_latency_unchanged.py` already does |
| 3 | mean luminance of preview vs full differs by < 5 %, and mean R/B ratio by < 5 % | computed host-side from the two JPEGs in `test_preview_matches_full_exposure.py` (§6) |
| 4 | `feature.md` §2 amended per O-2 | contract |

**Any failure ⇒ software downscale.** Criterion 3 is the one I expect to fail,
and it is the one that matters most: it is a direct proxy for the cross-fade
flicker in `feature.md` §4.

Conversely, the software path is abandoned only if its measured median
`decode + encode` exceeds **500 ms (`realhw`) / 700 ms (`realhw_ov3660`)** —
the point at which O-1's device-side clause becomes unmeetable at any
`PHOTO_PREVIEW_MIN_WIDTH` (160 already selects the IDCT-free 1/8 path, so there
is nothing left to tune).

### 4.7 Ordering — why capture latency does not regress

The constraint is `fb_count = 1`: the decode source is the camera framebuffer,
and holding it blocks the next `esp_camera_fb_get()`. The resolution is **not**
to copy the JPEG aside (a 250–500 KB PSRAM transient per capture — exactly what
§4.11 forbids) but to observe that the Core-1 task is single-threaded anyway:
while it generates a preview it cannot service the next capture regardless of
who owns the framebuffer. So the frame is held, and the *reporting* moves
earlier.

In `capturePhotoToStorage()`: on the **success** path, after
`storage::saveFile()`, record `s_pendingPreview = {id, result.data,
result.length}` and **skip** `camera::release()`. Every failure path keeps its
current `camera::release()` untouched.

```cpp
for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    runCaptureAttempt();          // stores, publishes s_lastCapture*, notifies BLE
    xSemaphoreGive(s_captureDoneSem);
    s_captureInFlight = false;    // <-- capture COMPLETE here, exactly as today
    producePendingPreview();      // 0 ms added to anything above
    camera::release();            // idempotent; the only remaining owner
}
```

```cpp
void producePendingPreview() {
    if (!s_pendingPreview.valid) return;
    // A CAPTURE that arrived during the SD write already flipped
    // s_captureInFlight back to true and latched a task notification. Producing
    // a preview now would delay that capture by the whole decode, which
    // feature.md §2 forbids — so drop it and serve that photo full.
    if (s_captureInFlight) {
        LOG_INFO(TAG_CAM, "[PREVIEW] skipped — capture pending");
        s_pendingPreview.valid = false;
        return;
    }
    if (previewStore::generate(s_pendingPreview.id, s_pendingPreview.data,
                               s_pendingPreview.len)) {
#if PHOTO_PREVIEW_PERSIST
        (void)previewStore::persist(s_pendingPreview.id);   // §4.8
#endif
    }
    s_pendingPreview.valid = false;
}
```

The pending-capture check is *before* the decode because `jpg2rgb565()` is a
single uninterruptible call; there is no mid-decode abort and inventing one is
not worth it for a 300–500 ms window.

Consequences, all deliberate:

- **`POST /capture` latency unchanged.** The response comes from
  `s_lastCaptureOk`/`s_lastCaptureId`, published inside `runCaptureAttempt()`
  before the semaphore give. `HTTP_CAPTURE_WAIT_TIMEOUT_MS` (6 s,
  `Config.h:411`) and the 409-in-flight window keep their exact semantics.
- **`PHOTO:<id>` over BLE unchanged**, same reason — so `feature.md` §4's
  "Capture over either transport behaves exactly as before" holds by
  construction.
- **`s_captureInFlight` is false during preview generation and the thumb
  write.** Correct for all three consumers: `waitForIdle()` (pre-sleep) exists
  to protect an in-flight *photo* write, and the photo is already committed and
  closed — losing a thumb to a deep sleep is harmless and it regenerates never
  (the photo is still served full, §4.9 tier 3); `pauseForMsc()` likewise, and
  §4.8 makes the thumb write take the same `SdLock` every other writer takes,
  so a USB handover cannot interleave with it; and `handleHttpCaptureRequest()`
  correctly reports the device as ready, because it is.
- The one thing delayed is a capture arriving *after* the previous one
  completed but before its preview finished — bounded at ~500 ms (or ~50 ms
  more with the thumb write), well inside the 6 s HTTP budget, and asserted in
  §6.

### 4.8 SD persistence of previews

**4.8.1 Location and naming.** `/thumbs/photo_<NNNNNN>.jpg`, the same 6-digit
zero-padded stem as the archive so the mapping is by construction and needs no
index. `storage::ensureMounted()` gains an `ensureDir(cfg::PREVIEW_DIR)`
alongside the existing photo-directory creation.

Rationale for the separate directory over
`/photos/photo_<NNNNNN>_thumb.jpg` — the co-located form is **safe**:
`photoStore::reconcileWithStorage()` matches on `strlen(base) == 16` plus the
`photo_` prefix and `.jpg` suffix (`PhotoStore.cpp:127,136-137`), and a
22-character thumb name fails the length test, so id reconciliation is not
corrupted. But that scan walks **every** entry in `/photos`
(`PhotoStore.cpp:116-149`), and co-locating doubles its entry count on the one
path that already worries about a card holding thousands of photos. A separate
directory makes the interaction structurally zero rather than filter-dependent,
keeps `/photos` byte-for-byte what it is today (relevant to O-3 and to anyone
copying the card off), and makes bulk thumb deletion a single directory.

**4.8.2 Cost in the capture path: zero on the critical path, 20–50 ms after
it.** The write happens in `producePendingPreview()`, i.e. after the capture
result has already been published to both transports (§4.7). The write itself
is 6–14 KB to 1-bit SD_MMC: ~5 ms of data at ~2 MB/s, the rest FAT directory
and allocation-table update — **20–50 ms** total, taken under `storage::SdLock`
exactly like `saveFile()`. Storage cost is **+2–4 %** per photo (≈10 KB against
250–500 KB).

**4.8.3 Failure never fails the capture.** By ordering: the photo is committed,
`commitId()` has run and both transports have been told, before the thumb is
touched. A failed thumb write is `LOG_WARNING(TAG_CAM, "[PREVIEW] thumb write
failed for %u")` and nothing else; the PSRAM copy is still in the LRU and still
served, and after eviction the photo simply degrades to full. There is no path
on which a thumb problem produces `PHOTO_FAILED`, a non-200 from
`POST /capture`, or a missing archive.

**4.8.4 The stale-thumb hazard — a real correctness bug, guarded.** Ids are
reusable in one specific way: if `photo_000042.jpg` is deleted from the card,
`reconcileWithStorage()` can reissue id 42. If the *thumb* for the old photo 42
survives, the device would serve a picture of the **deleted** photo as the
preview of the **new** one — a wrong image under a valid identifier, which is
worse than no preview. Guard, in `previewStore::persist()`:

1. Under `SdLock`, `SD_MMC.remove(thumbPath)` unconditionally *before* opening
   for write. Any pre-existing thumb for this id is destroyed first.
2. Write. On any failure (open, short write, close), `SD_MMC.remove(thumbPath)`
   again so no partial or stale file survives, then log and return false.

That makes "a thumb exists for id N" imply "it was produced from the current
photo N", which is the invariant §4.9 tier 2 relies on. The same guard covers
the ordinary saturated-id overwrite case that the existing ETag comment at
`HttpServer.cpp:265-269` already contemplates.

**4.8.5 Orphan thumbs — reversed in round 1.** With `/thumbs/` the
`reconcileWithStorage()` scan never sees a thumb, so there is no interaction
there. My round-0 position was that orphan thumbs (photo deleted, thumb
remains) were harmless and not worth reaping. **`feature.md` §2 now says
derived files "must never outlive the photo they were derived from", which is
stronger than the remove-before-write guard in 4.8.4** — that guard only covers
the case where the id is *recaptured*, and "never outlive" also covers the case
where it is not. Two changes:

1. **The device never serves an orphan.** §4.9 tier 2 checks
   `SD_MMC.exists(photoPath)` before reading the thumb. If the photo is gone,
   the request falls through to the full path, which produces today's `404` —
   which is also what `feature.md` §2 requires ("asking for either level of a
   photo that does not exist fails the same way it does today").
2. **The device reaps the orphan when it finds one.** On that same miss,
   `SD_MMC.remove(thumbPath)` under the already-held `SdLock`, logged at INFO.
   Reaping on discovery rather than by sweeping keeps the cost at one `remove()`
   on a path that has already decided to serve a slower response, and adds
   nothing at all to the capture path — which is what the separate directory
   was chosen to protect.

This is as close to "never outlive" as a device that does not own the deletion
can get: photos are removed by a human over USB MSC or a card reader, with the
firmware not running or not in control, so the device cannot act *at* deletion.
It can guarantee that an orphan is never served and never survives the first
request that notices it, and that a reused id never inherits a stale thumb
(4.8.4). Deleting a photo while the device is asleep and never asking for its
preview again leaves ~10 KB on the card — the only residual, and it is inert.

**4.8.6 USB MSC.** Thumbs are ordinary files and appear to the host under
`/thumbs/`. This is the user-visible change O-3 is about. While the host owns
the card, `storage::isSuspended()` makes tier 2 fail fast, so previews are
served from PSRAM only — see §4.9.

**4.8.7 No on-demand regeneration.** A photo whose thumb is absent (captured
before this firmware, thumb write failed, thumb deleted) is served full,
forever. Regenerating inside the HTTP handler would put a 500 KB SD read plus a
300–500 ms decode inside `handleClient()` on loopTask, per request, on a
one-connection server. Regenerating lazily on Core 1 would re-thumb an entire
card the first time a user browses it, thrashing the SD bus and delaying
captures for minutes. Both rejected for v1; if the "old photos are slow"
complaint ever arrives, the right answer is a bounded, explicitly-triggered
backfill, not an implicit one.

### 4.9 `esp32-s3/lib/HttpServer/HttpServer.cpp` — three-tier lookup

`handleGetPhoto()` gains one branch, after id validation and **before**
`storage::ensureMounted()`:

```cpp
const bool wantPreview =
    pServer->arg(cfg::HTTP_ARG_PHOTO_SIZE) == cfg::HTTP_PHOTO_SIZE_PREVIEW;
if (wantPreview) {
    // TIER 0 — the app requests the preview ~30 ms after the capture response,
    // so the common case is hit-in-progress. This wait is what buys the
    // sub-second picture.
    if (previewStore::isGenerating(id)) {
        (void)previewStore::waitFor(id, cfg::HTTP_PREVIEW_WAIT_TIMEOUT_MS);
    }
    // TIER 1 — PSRAM LRU. No SD, no lock beyond the metadata mutex.
    previewStore::Handle h = previewStore::acquire(id);
    // TIER 2 — the thumb on the card (~10 KB read, ~10-20 ms), promoted into
    // the LRU so the next open is tier 1. Fails fast under USB MSC.
    // GATED on the photo still existing, and reaps the thumb if it does not:
    // feature.md §2 forbids a derived file outliving its photo, and serving a
    // preview for a photo that 404s would contradict "asking for either level
    // of a photo that does not exist fails the same way it does today".
    if (!h.valid) {
        h = previewStore::acquireFromStorage(id);
    }
    if (h.valid) {
        sendPreview(id, h);
        previewStore::release(h);
        return;
    }
    // TIER 3 — no preview anywhere: fall through to the full photo. Never an
    // error (feature.md §2).
    LOG_INFO(TAG_HTTP, "Preview %u miss — serving full",
             static_cast<unsigned int>(id));
}
```

Placement and details:

- **Before the mount check on purpose.** Tier 1 is pure RAM, so a cached
  preview is served correctly while USB MSC owns the card and
  `storage::isSuspended()` is true — the app keeps showing pictures during a
  card-sharing session instead of collecting 503s. Tier 2 calls
  `storage::ensureMounted()`, which already fails fast when suspended. A tier-3
  miss falls into the existing full path and produces today's 503, unchanged.
- **Unrecognised `size` values are treated as `full`** (§4.2.1). An invalid
  enum value is a client bug; a 400 would create exactly the "error that only
  exists because of this feature" §2 forbids. Logged once at WARNING.
- `pServer->arg()` returns an empty `String` for an absent parameter, so a
  client that omits `size` takes the existing path with **zero** behavioural
  change.

`sendPreview(id, h)`:

```cpp
std::array<char, 40> etag{};   // "p999999-p-1048576" + quotes + NUL = 22
snprintf(etag.data(), etag.size(), "\"p%u-p-%u\"", id, (unsigned)h.len);
pServer->sendHeader("ETag", etag.data());
pServer->sendHeader("Cache-Control", cfg::HTTP_PREVIEW_CACHE_CONTROL);
pServer->sendHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_PREVIEW);
if (pServer->header("If-None-Match") == etag.data()) {
    pServer->send(304, cfg::HTTP_CONTENT_TYPE_JPEG, "");
    return;
}
pServer->setContentLength(h.len);
pServer->send(200, cfg::HTTP_CONTENT_TYPE_JPEG, "");
// Same chunked write loop as the full path — watchdog fed per chunk, same
// HTTP_TRANSFER_DEADLINE_MS — but sourced from PSRAM: NO SdLock per chunk and
// no File handle. lwIP copies into its own pbufs, so writing straight from the
// pinned slot is safe.
```

The full path gains only
`pServer->sendHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_FULL)`
and keeps its `no-cache` and its `"p<id>-<size>"` validator byte-for-byte, so
caches populated before this feature stay valid. Both etag buffers widen from
32 to 40 bytes; 32 was already only 3 bytes clear of the worst case.

**`X-Photo-Size` placement is load-bearing, not cosmetic.** On both tiers the
`sendHeader()` call sits **above** the `If-None-Match` branch, so the header is
carried by the `304` as well as the `200`. `WebServer` emits queued headers on
whichever `send()` runs, so putting it after the branch would strip it from
exactly the responses a warm client sees most — and a client whose entire
substitution test is "is this header `preview`?" would then misread every
revalidation as a fallback. Confirmed for `@main`: the header is emitted on
**both levels**, on **200 and 304**, and its absence means old firmware, which
the client reads as `full`. No Content-Length heuristic is needed on any path.

**`acquireFromStorage()` (tier 2), in full:**

1. `storage::ensureMounted()` — false (card absent, or suspended for USB MSC)
   ⇒ invalid handle, no log noise. Tier 1 has already had its chance, so a
   suspended card simply means "no preview", not an error.
2. Under one `storage::SdLock`: `deepsleep::generateFilename()` for the photo,
   `SD_MMC.exists(photoPath)`. **Absent ⇒ the thumb is an orphan**:
   `SD_MMC.remove(thumbPath)`, `LOG_INFO(TAG_HTTP, "Preview %u: reaped orphan
   thumb")`, return invalid. The handler then falls through to the full path,
   which answers the `404` the contract requires.
3. Still under the lock: `previewStore::thumbPath()`, `SD_MMC.exists()`, open,
   size-check against `cfg::PREVIEW_MAX_BYTES`, read into a claimed slot's
   PSRAM buffer, close.
4. Commit `{id, len}` and pin, exactly as `generate()` does — so the next open
   of the same photo is a tier-1 hit and the ETag is unchanged.

The lock is held across a ~10 KB read (~10–20 ms), not across the socket write:
the handler streams from the pinned PSRAM buffer afterwards, so the SD bus is
free for the duration of the transfer exactly as on the full path.

**Tier-1/tier-2 byte identity.** `persist()` writes the same buffer
`generate()` produced, and `acquireFromStorage()` reads it back whole, so a
preview served from PSRAM and the same preview served from the card are
byte-identical and carry the same `"p<id>-p-<len>"` validator. Without that
property a client's cached entry could be invalidated by nothing more than an
LRU eviction on the device — which, with a 300 s TTL, would be a silently
wasted revalidation on every eviction.

### 4.10 Logging

One INFO line per capture on the Core-1 task, carrying everything the bench
needs for O-1 and §4.6:

```
[PREVIEW] 42: 1600x1200 -> 200x150 (1/8), 9218 bytes, decode 287 ms, encode 24 ms
[PREVIEW] 42: thumb /thumbs/photo_000042.jpg written (9218 bytes, 31 ms)
```

If §4.5 is ever enabled, its counterpart:

```
[PREVIEW-SG] 42: 320x240, 11402 bytes, switch 18 ms, settle 2 frames, grab 74 ms, restore 361 ms, total 453 ms
```

Failure lines, all INFO/WARNING and never ERROR — a missing preview is a
degraded path, not a fault:

- `[PREVIEW] skipped — capture pending`
- `[PREVIEW] no SOF marker` / `[PREVIEW] progressive JPEG unsupported`
- `[PREVIEW] rgb buffer alloc failed (%zu bytes)`
- `[PREVIEW] cache full — all slots pinned`
- `[PREVIEW] encode exceeded %zu bytes — dropped`
- `[PREVIEW] thumb write failed for %u`
- `Preview %u miss — serving full` / `Preview %u served from thumb` (Core 0, `TAG_HTTP`)
- `Preview %u: reaped orphan thumb` (Core 0, `TAG_HTTP`, §4.8.5)
- `[PREVIEW] cache cleared (%s)` where `%s` is `reconcile` or `msc-resume` (§4.4)
- `[PREVIEW] scale rejected — aspect drift %u ppt` (§4.4, future framesizes only)

### 4.11 Data & memory

**Internal SRAM — the ≤512 KB per-feature budget.**

| Item | Bytes | Lifetime |
| --- | --- | --- |
| `Slot s_slots[3]` (id, ptr, len, lastUsed, pins) | 72 | permanent |
| `s_lock`, `s_rgb`, `s_rgbCap`, `s_generatingId`, `s_pendingPreview` | ~40 | permanent |
| tjpgd workspace — `esp_jpg_decode()` `malloc(3100)` | 3,100 | transient, Core 1 |
| jpge encoder object + 16 MCU line buffers (`16 × pw × 3`) | 9,600 (pw=200) / 12,288 (pw=256), + ~3 KB state | transient, Core 1 |
| Thumb write: one `File` handle + FAT sector cache | ~1,500 | transient, Core 1 |
| Preview HTTP stream | **0** — writes straight from the pinned PSRAM buffer; `s_txChunk` is untouched on this path | — |
| ETag buffers widened 32→40 | +16 | transient, Core 0 |
| **Peak new internal RAM** | **≈16 KB (`realhw`) / ≈19 KB (`realhw_ov3660`)** | **3–4 % of budget** |

**PSRAM** (outside the 512 KB budget, but where the images live).

| Item | `realhw` (UXGA) | `realhw_ov3660` (QXGA) |
| --- | --- | --- |
| RGB565 intermediate @ 1/8, allocated once, retained | 200×150×2 = **60,000** | 256×192×2 = **98,304** |
| 3 preview slots @ `PREVIEW_MAX_BYTES` (typical fill 6–14 KB) | 98,304 | 98,304 |
| **Total new PSRAM** | **158,304 (≈155 KB)** | **196,608 (≈192 KB)** |
| Already resident: camera framebuffer | ~384 KB | ~630 KB |
| Available | 8 MB | 8 MB |

Rejected sizings, with the arithmetic that rejected them:

- **`JPG_SCALE_4X` (400×300 / 512×384)** — the "~400 px wide" target. RGB565
  becomes 240,000 B (`realhw`) / **393,216 B** (`realhw_ov3660`); the QXGA
  figure alone is 77 % of the entire per-feature RAM budget if it ever lands in
  internal RAM, and it buys ~1.6× the decode time (the IDCT is skipped
  altogether at 1/8) for detail a card "a couple of hundred pixels tall" cannot
  display. Reachable with `-DPHOTO_PREVIEW_MIN_WIDTH=320`, and the §4.10 line
  makes the cost visible immediately.
- **Staging a copy of the archive JPEG** to release the framebuffer early.
  250–500 KB allocated and freed on *every* capture is the worst thing this
  feature could do to the PSRAM heap, and §4.7 shows it buys nothing.

**Fragmentation.** One rule, enforced by structure: *no large transient PSRAM
allocation exists anywhere in this feature.* The RGB565 buffer is allocated on
the first capture and never freed. Slot buffers are allocated at
`PREVIEW_MAX_BYTES` on first use and **reused in place** — never freed on
eviction, only overwritten. The total number of PSRAM allocations this feature
ever performs is `1 + PREVIEW_CACHE_SLOTS = 4`, all in the first few captures
of a session, all permanent. Nothing here can fragment the heap `esp_camera`
needs for a framebuffer allocation — which matters especially if §4.5 is ever
enabled (see 4.5.5).

### 4.12 Pin configuration

No change. Camera bus (XCLK 15, SCCB 4/5, D0–D7 on 11/9/8/10/12/18/17/16,
VSYNC 6, HREF 7, PCLK 13), SD_MMC (CMD 38, CLK 39, D0 40 — 1-bit because the
4-bit lines collide with the camera), button (GPIO 0) and the RGB LED
(48/47/21, LEDC channels 4/5/6 on timers 2/3, clear of the camera's
`LEDC_CHANNEL_0`/`TIMER_0`) all keep their assignments. No peripheral is added,
so no new conflict surface exists; the existing audit stands.

### 4.13 `esp32-s3/lib/CameraHandler/CameraMock.cpp`

The current `MOCK_JPEG` is a **1×1 pixel** image (its SOF0 declares
`0x0001 × 0x0001`). Nothing can be downscaled from it, so as it stands the
`wokwi` env could only ever exercise the fallback branch and the simulate suite
could not cover the feature at all.

Replace it with a real 64×48 baseline JPEG (fixed gradient/checker, ~1.2 KB of
`.rodata`). With `PREVIEW_MIN_WIDTH = 160`, `chooseScale(64)` selects
`JPG_SCALE_NONE`, so the sim runs the identical decode → re-encode path with a
6 KB RGB565 intermediate that fits `PREVIEW_INTERNAL_FALLBACK_MAX` on the
PSRAM-less `wokwi` build. That is what makes §6's simulate scenarios real tests
rather than smoke. `camera_mock::release()` stays a no-op and the buffer stays
`static const`, so holding the pointer across `producePendingPreview()` is safe
in the sim too.

### 4.14 Execution flow

**Nominal (app taps capture over SoftAP):**

1. `t=0` — `POST /capture` → `handleHttpCaptureRequest()` →
   `capture::request(wait=true, 6000)`.
2. `t≈390` — Core 1: `saveFile()` done, `commitId()`, `[SAVED]`,
   `s_lastCapture*` published, semaphore given, `s_captureInFlight = false`.
   loopTask returns `200 {"id":42}`. **Identical to today.**
3. `t≈390…` — Core 1 continues into `producePendingPreview()`;
   `s_generatingId = 42`.
4. `t≈420` — app issues `GET /photos/42?size=preview`. `isGenerating(42)` is
   true ⇒ `waitFor()` polls, watchdog-fed, on loopTask.
5. `t≈700` — slot committed, `s_generatingId` cleared, `[PREVIEW]` logged.
6. `t≈700` — `waitFor()` returns, tier 1 hits, `200 image/jpeg`,
   `Content-Length: 9218`, `ETag: "p42-p-9218"`,
   `Cache-Control: private, max-age=300`, `X-Photo-Size: preview`, streamed from
   PSRAM with no SD involvement.
7. `t≈730` — Core 1 writes `/thumbs/photo_000042.jpg` and releases the frame.
8. `t≈800` — picture on screen; the app starts the full fetch in the background
   and swaps it in 2–6 s later.

**Re-open, same session, within 300 s:** the app's HTTP cache answers with no
request at all (§4.2.3). After 300 s: revalidation → `304` carrying
`X-Photo-Size: preview`, ~100 bytes.

**Re-open after a reboot:** tier 1 misses (PSRAM is volatile), tier 2 reads
`/thumbs/photo_000042.jpg` in ~10–20 ms and promotes it into the LRU;
`Preview 42 served from thumb`. This is what §4.8 buys.

**Photo with no thumb (pre-feature capture, failed write):** tier 3, `Preview 7
miss — serving full`, and the response is byte-identical to today's with
`X-Photo-Size: full` telling the app not to fetch it twice.

**Photo deleted, thumb left behind:** tier 1 misses (or was cleared on
`resumeAfterMsc`), tier 2 finds no `photo_000007.jpg`, removes
`/thumbs/photo_000007.jpg`, logs `Preview 7: reaped orphan thumb`, and the full
path answers `404` — the same failure the endpoint gives today for a photo that
does not exist, as `feature.md` §2 requires. The derived file does not outlive
the photo past the first request that looks for it.

**Card swapped, or NVS erased, while awake:** `reconcileWithStorage()` fires on
the next capture's id collision and calls `previewStore::clearAll()`, so no
cached preview can be served against a reissued id. A client still inside its
300 s window may show a stale preview until it revalidates; the device itself
never serves one.

**Burst:** a second `CAPTURE` between steps 2 and 3 sets `s_captureInFlight`
and latches a task notification; `producePendingPreview()` sees it, logs
`[PREVIEW] skipped — capture pending`, and the second capture starts
immediately. The first photo is served full.

**USB MSC session:** `capture::request()` refuses new captures as today, so no
new previews or thumbs appear; tier 1 still serves from RAM, tier 2 fails fast
on `storage::isSuspended()`, and `?size=full` returns the existing 503.

**Deep sleep during generation:** possible now that `s_captureInFlight` clears
before the preview, and harmless — the photo is committed and closed, the
preview path holds no SD lock across the sleep decision (the thumb write takes
`SdLock` for its own duration like any other writer), and losing a thumb costs
one degraded fetch.

### 4.15 Unit tests (`esp32-s3/tests/unit/`)

New suite **`tests/unit/test_preview_store/test_preview_store.cpp`** — runs in
the `wokwi` env, no `test_ignore` entry needed:

- `jpegDimensions`: the 64×48 mock returns 64/48; truncated-before-SOF0 →
  false; SOF2 (progressive) → false; APP0+APP1+DQT before SOF0 still found
  (segment-chain walk, not a fixed offset); `nullptr` / zero length → false.
- `chooseScale`: (1600,1200) → `JPG_SCALE_8X`; (2048,1536) → `JPG_SCALE_8X`;
  (640,480) → `JPG_SCALE_4X`; (320,240) → `JPG_SCALE_2X`; (64,48) →
  `JPG_SCALE_NONE`; and with `PREVIEW_MIN_WIDTH` at 320, (1600,1200) →
  `JPG_SCALE_4X` (the documented build-flag behaviour).
- `chooseScale` **aspect guard** (`feature.md` §2, round 1): for every scale it
  returns, `|pw*h - ph*w| * 1000 <= PREVIEW_ASPECT_TOLERANCE_PPT * w * ph` —
  the contract's same-aspect-ratio clause as one assertion. Note the `w * ph`
  normalisation (§4.4): normalising by `w * h` is 8× too lenient at 1/8 scale
  and the sweep would pass with the guard effectively disabled. Swept over
  ~2600 synthetic dimension pairs rather than spot-checked, plus both shipping
  profiles.
- `chooseScale` **hostile case**: `chooseScale(1600, 967)` must return
  `JPG_SCALE_4X`, not `JPG_SCALE_8X` — 1/8 gives 200×120 at 7.3 ppt drift
  (refused), 1/4 gives 400×241 at 3.1 ppt (accepted). Do **not** substitute
  1284×968 here: it drifts only 3.1 ppt at 1/8 and therefore *passes*, so
  asserting a fallback for it asserts the opposite of the rule.
- `thumbPath`: id 42 → `/thumbs/photo_000042.jpg`; id 999999 → 6 digits, no
  overflow of a `cfg::FILENAME_BUF_SIZE` buffer.
- Cache semantics against the real slot array: insert 4 with
  `PREVIEW_CACHE_SLOTS = 3` ⇒ the oldest is gone, the newest 3 `acquire()`;
  a **pinned** slot is never chosen for eviction (pin the LRU, insert, assert
  the next-oldest went instead); `acquire()` on an unknown id returns an
  invalid handle; `release()` of an invalid handle is a no-op.
- `generate()` on the mock frame (real `jpg2rgb565` + `fmt2jpg_cb`): returns
  true, output starts `FF D8`, ends `FF D9`, and is shorter than the source.
- `persist()` stale-thumb guard (§4.8.4): pre-create a thumb for id 7 with
  known bytes, `persist(7)`, assert the file's bytes are the new ones; then
  make the write fail (fill the card / open a path under a missing dir) and
  assert **no** file remains for id 7.
- `acquireFromStorage()` orphan gate (§4.8.5): write a thumb for id 9 with **no**
  `/photos/photo_000009.jpg`, call it, and assert the handle is invalid **and**
  the thumb file is gone afterwards — the "must never outlive" clause as one
  assertion. With the photo present, the same call returns a valid handle and
  leaves both files alone.
- `clearAll()` (§4.4): populate three slots, `clearAll()`, assert every
  `acquire()` now misses; with one slot **pinned**, `clearAll()` still makes it
  unmatchable while the pinned reader's pointer stays readable until
  `release()`.
- **Slot reservation** (§4.3) — *specified, NOT YET WRITTEN; see
  `negotiation.log`.* A failed fill must not strand its slot: drive
  `generate()` into its encode-failure path `PREVIEW_CACHE_SLOTS + 1` times and
  assert a subsequent good `generate()` still lands, proving `~SlotFill`
  cleared `filling` each time. The cross-core interleaving the flag exists for
  is not reproducible in a single-threaded Unity test, so the leak invariant is
  what is testable here. Listed rather than written because the `filling` fix
  landed after the implementation was accepted and `@main` asked for a
  docs-only change; it is the one gap between this section and the tree.

Extend **`tests/unit/test_http_server/test_http_server.cpp`**: `isRunning()`
still holds after a start with the preview branch compiled in (request-level
behaviour is E2E's job — it needs a real TCP peer).

After implementation run `./test.sh all` and `./test.sh e2e simulate`, plus
`./test.sh e2e real` on the bench, and record every outcome in
`features/2026-08-22-2355-855c85cb-fast-photo-preview/negotiation.log` as
`tested:` / `e2e_tested:` lines.

## 5. Commit Plan

> Ordered atomic Conventional Commits, subjects ≤50 characters. Every commit
> leaves the tree buildable (`pio run`) and the existing suite green; the
> feature becomes reachable at commit 6.

1. **`feat(esp32): add photo preview config knobs`**
   - `esp32-s3/include/Config.h` — `HTTP_ARG_PHOTO_SIZE`, `HTTP_PHOTO_SIZE_*`,
     `HTTP_HEADER_PHOTO_SIZE`, `HTTP_PREVIEW_CACHE_CONTROL`, `PREVIEW_DIR`,
     `HTTP_PREVIEW_WAIT_TIMEOUT_MS` and the `PHOTO_PREVIEW_*` build-flag block.
     Pure addition, no consumer.

2. **`feat(esp32): add PreviewStore downscale cache`**
   - `esp32-s3/lib/PreviewStore/PreviewStore.{h,cpp}` (new) —
     `jpegDimensions()`, `chooseScale()`, `thumbPath()` (all pure), the pinned
     LRU with its metadata mutex, and `generate()` over `jpg2rgb565` +
     `fmt2jpg_cb`. Retained RGB565 buffer; no transient large allocation.

3. **`feat(esp32): persist previews to /thumbs on SD`**
   - `esp32-s3/lib/PreviewStore/PreviewStore.cpp`,
     `esp32-s3/lib/Storage/Storage.cpp` — `persist()` with the §4.8.4
     remove-before-write / remove-on-failure guard, `acquireFromStorage()` with
     the §4.8.5 photo-existence gate and orphan reap, plus
     `ensureDir(PREVIEW_DIR)` on mount. Behind `PHOTO_PREVIEW_PERSIST`.

4. **`feat(esp32): use a real JPEG in camera mock`**
   - `esp32-s3/lib/CameraHandler/CameraMock.cpp` — replace the 1×1 `MOCK_JPEG`
     with a 64×48 baseline frame so the `wokwi` env exercises the real path.

5. **`feat(esp32): drop preview cache on id reissue`**
   - `esp32-s3/lib/PreviewStore/PreviewStore.cpp`,
     `esp32-s3/lib/PhotoStore/PhotoStore.cpp`, `esp32-s3/src/CaptureService.cpp`
     — `clearAll()` wired to `reconcileWithStorage()` and `resumeAfterMsc()`,
     the device-side half of the 300 s preview TTL (§4.4).

6. **`feat(esp32): produce preview after each capture`**
   - `esp32-s3/src/CaptureService.{h,cpp}`, `esp32-s3/src/main.cpp` — hold the
     framebuffer past `saveFile()`, publish the result and clear
     `s_captureInFlight` *first*, then `producePendingPreview()` (skipped when
     another capture is pending), then `camera::release()`. Wire
     `previewStore::init()`. Capture latency unchanged.

7. **`feat(esp32): serve /photos/{id}?size=preview`**
   - `esp32-s3/lib/HttpServer/HttpServer.cpp` — the `size` branch ahead of the
     mount check, bounded wait-for-in-progress, the PSRAM→thumb→full tier
     ladder, `sendPreview()` streaming from pinned PSRAM with no SdLock, the
     `"p<id>-p-<len>"` ETag, per-tier `Cache-Control` (preview
     `private, max-age=300`), and `X-Photo-Size` on both levels, emitted above
     the `If-None-Match` branch so it rides the 304 too.

8. **`test(esp32): cover preview sizing and cache`**
   - `esp32-s3/tests/unit/test_preview_store/test_preview_store.cpp` (new),
     `esp32-s3/tests/unit/test_http_server/test_http_server.cpp`.

9. **`test(e2e): cover both photo detail tiers`**
   - Everything listed in §6.

## 6. E2E Test Plan

> Split by what each harness can do. The Wokwi simulator has no inbound TCP, so
> **simulate** scenarios assert on serial only — production, ordering, sizing,
> thumb writes, skip-on-burst. Anything needing an HTTP request is a
> `bleak`-marked real-hardware witness using `urllib.request`, exactly as
> `02_nominal_capture/test_sta_join_capture.py` already does. Run
> `./test.sh e2e simulate` and, on the bench, `./test.sh e2e real`.

### 01_system_ready/test_preview_store_ready.py  *(simulate)*
- **User Story**: The device comes up able to produce previews.
- **Steps**: boot → wait-serial `"Setup complete"`.
- **Assertions**: no `[PREVIEW] rgb buffer alloc failed`; `/thumbs` created
  (serial shows no `cannot create /thumbs`); the boot banner still reaches
  `"Connectivity mode active"` — the feature adds nothing to the boot path.

### 01_system_ready/test_preview_route_accepts_size.py  *(bleak, real)*
- **User Story**: The new level-of-detail parameter is understood, and a bad
  one never produces a new kind of error.
- **Steps**: Wi-Fi up, then `GET /photos/0?size=preview`,
  `GET /photos/0?size=bogus`, `GET /photos/0`.
- **Assertions**: all three → **404** with the existing
  `{"error": "photo not found"}` — the parameter is parsed, an unknown value
  degrades to `full`, and no status code exists that did not exist before.
  Serial: `Preview 0 miss — serving full`.

### 02_nominal_capture/test_preview_produced_after_save.py  *(simulate)*
- **User Story**: Taking a photo also readies a small version of it.
- **Steps**: boot → wait-serial `"Setup complete"` → delay 1000 ms → press btn1
  200 ms → wait-serial `"thumb /thumbs/"`.
- **Assertions**: `[SAVED]` appears **before** `[PREVIEW]`, and `[PREVIEW]`
  before the thumb line — the §4.7 ordering guarantee, and the assertion that
  fails loudly if anyone moves the decode inline; the `[PREVIEW]` line matches
  `\[PREVIEW\] \d+: 64x48 -> 64x48 \(1/1\), \d+ bytes, decode \d+ ms, encode \d+ ms`;
  no `Task watchdog` line.

### 02_nominal_capture/test_capture_latency_unchanged.py  *(simulate)*
- **User Story**: Capture behaves exactly as before — `feature.md` §4's last
  criterion, and the regression guard for the whole ordering design.
- **Steps**: boot → press btn1 200 ms → wait-serial `"[PREVIEW]"`.
- **Assertions**: the serial-timestamp delta from `"Short press: capturing
  photo"` to `[SAVED]` is within 50 ms of the same delta in
  `scenarios/short_press_still_captures.log` — the pre-feature baseline, read
  from that recorded log rather than hard-coded.

### 02_nominal_capture/test_preview_after_capture.py  *(bleak, real)*
- **User Story**: The picture just taken comes back small and fast.
- **Steps**: `POST /capture` → read `id` → immediately
  `GET /photos/{id}?size=preview`, then `GET /photos/{id}`.
- **Assertions**: preview is `200`, `image/jpeg`, `X-Photo-Size: preview`,
  `Cache-Control: private, max-age=300`, body `FF D8`…`FF D9`,
  `Content-Length` == received bytes, **< 32768** and **< 1/5 of the full
  length**; full is `200`, `X-Photo-Size: full`, `Cache-Control: no-cache`;
  serial carries `[PREVIEW] {id}: 1600x1200 -> 200x150 (1/8)`.

### 02_nominal_capture/test_preview_time_to_first_picture.py  *(bleak, real)*
- **User Story**: O-1's device-side clause, measured rather than estimated.
- **Steps**: `POST /capture`, timestamped; on the response, immediately
  `GET /photos/{id}?size=preview`, timestamped at first and last byte.
- **Assertions**: tap→last-preview-byte **≤ 2000 ms** — a ceiling that catches
  a real regression without making CI hostage to RF conditions. The measured
  value plus the `[PREVIEW]` decode/encode milliseconds are printed and
  recorded in `negotiation.log` as an `e2e_tested:` line; **that number is what
  settles O-1 and §4.6.**

### 02_nominal_capture/test_preview_matches_full_exposure.py  *(bleak, real)*
- **User Story**: The preview and the full photo are the same picture, so the
  cross-fade is invisible — `feature.md` §4 bullet 2, and §4.6 criterion 3.
- **Steps**: capture once, fetch both tiers, decode both host-side (Pillow).
- **Assertions**: mean luminance differs by **< 5 %** and the mean R/B ratio by
  **< 5 %**; the preview downscaled-and-compared against the full at 32×24
  correlates **> 0.95**; and — `feature.md` §2 round 1 — the two tiers' decoded
  dimensions give the **same aspect ratio within 0.5 %**, so the swap cannot
  change the shape of the picture. Under the primary mechanism all four pass
  trivially (same frame, same exposure, same power-of-two divisor); they are
  the gate that would fail if §4.5 were ever adopted, which is exactly why they
  exist.

### 02_nominal_capture/test_preview_and_full_etags_differ.py  *(bleak, real)*
- **User Story**: A cached preview is never mistaken for the full photo.
- **Steps**: capture → fetch both tiers → re-fetch each with `If-None-Match`
  set to its own ETag, then each with the *other* tier's ETag.
- **Assertions**: the ETags differ, the preview's matches `"p\d+-p-\d+"`;
  same-tier revalidation → `304`; cross-tier revalidation → `200` with the full
  body, never `304`; the full tier's ETag still matches the pre-feature
  `"p<id>-<size>"` shape. **Every** response in the run — 200s and 304s, both
  tiers — carries `X-Photo-Size`, and the 304s carry the right value. This is
  the regression guard for §4.9's header-above-the-branch rule: put the
  `sendHeader()` below the `If-None-Match` check and this test is the only one
  that fails.

### 03_robustness_and_limits/test_thumb_survives_reboot.py  *(bleak, real)*
- **User Story**: A photo taken yesterday still opens instantly today — the
  whole point of §4.8.
- **Steps**: capture, note the id → reboot the device (serial console) → bring
  Wi-Fi back up → `GET /photos/{id}?size=preview`.
- **Assertions**: `200` with `X-Photo-Size: preview` although PSRAM was wiped;
  serial shows `Preview {id} served from thumb` and **no** `[PREVIEW]` line
  (nothing was regenerated); the bytes equal those served before the reboot.

### 03_robustness_and_limits/test_preview_falls_back_to_full.py  *(bleak, real)*
- **User Story**: A photo with no preview still shows — it just takes as long
  as it does today.
- **Steps**: delete `/thumbs/photo_<NNNNNN>.jpg` for a known id over USB MSC
  (or capture with `PHOTO_PREVIEW_PERSIST=0`), evict it from the LRU by
  capturing `PREVIEW_CACHE_SLOTS` more, then `GET …?size=preview`.
- **Assertions**: `200`, `X-Photo-Size: full`, `Content-Length` equal to the
  full photo, bytes identical to `GET /photos/{id}`; serial `Preview {id} miss
  — serving full`; **no** 4xx/5xx anywhere in the run.

### 03_robustness_and_limits/test_preview_lru_and_thumb_tiers.py  *(bleak, real)*
- **User Story**: The device keeps a bounded number ready in memory and the
  rest on the card.
- **Steps**: capture `PREVIEW_CACHE_SLOTS + 2` photos, then request
  `?size=preview` for each id oldest-first.
- **Assertions**: **every** id returns `X-Photo-Size: preview`; the newest
  `PREVIEW_CACHE_SLOTS` produce no `served from thumb` line and the older ones
  do — proving both tiers are live and that SD persistence, not cache depth, is
  what makes the feature complete.

### 03_robustness_and_limits/test_stale_thumb_never_served.py  *(usb_msc + bleak, real)*
- **User Story**: A recycled photo id never shows the deleted photo's picture —
  the §4.8.4 hazard.
- **Steps**: capture id N → over USB MSC delete `/photos/photo_<N>.jpg` but
  **leave** `/thumbs/photo_<N>.jpg` → return the card → force reconciliation by
  capturing again until id N is reissued → `GET /photos/N?size=preview`.
- **Assertions**: the preview returned corresponds to the **new** photo
  (correlates > 0.95 with `GET /photos/N` at 32×24), never the deleted one;
  serial shows the thumb was rewritten, not reused.

### 03_robustness_and_limits/test_thumb_write_failure_keeps_capture.py  *(simulate)*
- **User Story**: A problem storing the small copy never costs the photo.
- **Steps**: boot with a diagram whose card fills after the photo write (or with
  `/thumbs` pre-created as a *file*, forcing the open to fail) → press btn1.
- **Assertions**: `[SAVED]` present, `POST /capture`-equivalent success path
  taken, `[PREVIEW] thumb write failed` at WARNING, **no** `PHOTO_FAILED`, no
  ERROR, and the device stays responsive to a following press.

### 03_robustness_and_limits/test_preview_skipped_during_burst.py  *(simulate)*
- **User Story**: An impatient double-tap is never slowed by preview work.
- **Steps**: boot → press btn1 twice, 200 ms apart → wait for the second
  `[SAVED]`.
- **Assertions**: `[PREVIEW] skipped — capture pending` exactly once; two
  distinct `[SAVED]` lines; the second capture starts within 100 ms of the
  first `[SAVED]` timestamp; the second photo does get a `[PREVIEW]` line.

### 03_robustness_and_limits/test_preview_served_during_usb_msc.py  *(usb_msc + bleak, real)*
- **User Story**: Pictures already on screen keep working while the card is
  plugged into a computer.
- **Steps**: capture → enable USB MSC over the serial console →
  `GET /photos/{id}?size=preview` and `GET /photos/{id}`.
- **Assertions**: preview `200`, `X-Photo-Size: preview`, served from RAM
  (no `served from thumb` line, no SD activity, no `SD bus busy`); full
  `503 {"error":"storage unavailable"}`; disabling MSC restores the full fetch
  **and** the thumb tier.

### 03_robustness_and_limits/test_preview_no_sd_never_errors.py  *(simulate)*
- **User Story**: A device that cannot store photos gains no new failure mode.
- **Steps**: boot with `diagram_no_sd.json` → press btn1 200 ms.
- **Assertions**: serial shows `"SD init failed"` and **no** `[PREVIEW]` line
  of any kind — a preview is only ever produced from a durably stored photo;
  the device stays responsive to a following press.

### 03_robustness_and_limits/test_orphan_thumb_is_reaped.py  *(usb_msc + bleak, real)*
- **User Story**: A leftover small copy of a deleted photo is neither shown nor
  kept — `feature.md` §2 "must never outlive the photo they were derived from".
- **Steps**: capture id N → over USB MSC delete `/photos/photo_<N>.jpg` and
  **leave** `/thumbs/photo_<N>.jpg` → return the card → reboot (so the PSRAM
  cache is empty and tier 2 is the only source) → `GET /photos/N?size=preview`
  → re-mount over MSC and list `/thumbs`.
- **Assertions**: the request returns **404**, the same failure the endpoint
  gives today for a missing photo — not a preview, and not a new status code;
  serial shows `Preview N: reaped orphan thumb`; `/thumbs/photo_<N>.jpg` is
  **gone** from the card afterwards.

### 03_robustness_and_limits/test_preview_cache_cleared_on_msc.py  *(usb_msc + bleak, real)*
- **User Story**: A card that changed under the device never leaves a stale
  picture behind — the device-side half of the 300 s TTL (§4.4).
- **Steps**: capture id N and fetch its preview (populating tier 1) → enable
  USB MSC → disable it again → `GET /photos/N?size=preview`.
- **Assertions**: serial shows `[PREVIEW] cache cleared (msc-resume)`; the
  request is served from **tier 2** (`Preview N served from thumb`), not tier 1
  — proving the RAM cache was actually dropped; the bytes are identical to the
  pre-MSC response, so a client's cached entry is still valid and the ETag
  matches (the §4.9 byte-identity property).

### 03_robustness_and_limits/test_preview_wait_is_bounded.py  *(bleak, real)*
- **User Story**: Waiting for a preview never wedges the device.
- **Steps**: `POST /capture`; the instant it returns, fire
  `GET /photos/{id}?size=preview` and, from a second host thread, `GET /health`.
- **Assertions**: the preview response arrives within
  `HTTP_PREVIEW_WAIT_TIMEOUT_MS + 1000 ms`; `/health` answers `200` once the
  preview request completes — documenting the single-connection stall rather
  than pretending it does not exist; no `Task watchdog got triggered` and no
  reboot banner for the whole run.

## 7. Examples

Reference examples under `esp32-s3/examples/` that ground the implementation:

- **`esp32-s3/examples/Esp32-CamWebsocket/WebSocket_Stream_Async.ino`** — the
  closest thing in the tree to "one capture, two consumers": camera grab,
  filesystem write and network send contending for one device. Read it for the
  framebuffer ownership discipline (`esp_camera_fb_get()` /
  `esp_camera_fb_return()` strictly paired, one outstanding frame at a time),
  which is the exact constraint §4.7 works around with `fb_count = 1`.
  Reference only — no WebSocket and no streaming is added here.
- **`esp32-s3/examples/Esp32-OV3660-Camera/OV3660_Camera.ino`** — the sensor
  profile behind the `realhw_ov3660` column of §1 and §4.11 (`FRAMESIZE_QXGA`,
  quality 10, `CAMERA_FB_IN_PSRAM`), and the reference for
  `esp_camera_sensor_get()` / `s->set_framesize()` if §4.5 is ever unlocked.
  Note while reading it that it configures once at boot and never changes
  framesize at runtime — which is precisely the operation §4.5 would introduce
  and §4.5.2/§4.5.5 price.
- **`esp32-s3/examples/arduino-esp32/libraries/WebServer/examples/PathArgServer/PathArgServer.ino`**
  — `UriBraces("/users/{}")` + `server.pathArg(0)`, the registration
  `GET /photos/{id}` already uses. Relevant here because `size` arrives through
  `server.arg("size")`, the *query*-argument accessor, which coexists with
  `pathArg()` on the same route: two separate namespaces, no route change.
- **`esp32-s3/examples/arduino-esp32/libraries/WebServer/examples/ChunkWriting/ChunkWriting.ino`**
  — listed deliberately as the pattern to **avoid** on both tiers: chunked
  transfer-encoding omits `Content-Length`, which the contract requires and
  which the app's image loader uses to reject a truncated body. The preview
  path calls `setContentLength()` before `send(200, …)` for the same reason the
  full path does.
- **`esp32-s3/examples/arduino-esp32/libraries/SD_MMC/examples/SDMMC_Test/SDMMC_Test.ino`**
  — `SD_MMC` mount, `mkdir`, `exists()`, `remove()` and small-file write: the
  pattern behind `ensureDir(cfg::PREVIEW_DIR)` and the §4.8.4
  remove-before-write guard. Also worth reading to confirm what §4.9 tier 1
  claims: serving a *cached* preview performs none of these calls and takes no
  `SdLock`, which is what makes it legal while USB MSC owns the card.
- **`esp32-s3/examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3`** — board
  wiring reference confirming the §4.12 "no pin change" claim against the
  camera bus and the 1-bit SD_MMC lines this feature leaves untouched.
