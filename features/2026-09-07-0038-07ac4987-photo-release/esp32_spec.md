---
id: 2026-09-07-0038-07ac4987-photo-release
title: Photo release — the camera hands its photos to the phone and lets them go
spec: esp32
status: agreed
objection_count: 0
created: 2026-09-07
---

# ESP32 Review — Photo release

## 1. Verdict

**Feasible. No objections.** Two constraints decide the whole shape and neither is negotiable.

- **HTTP handlers run on the AsyncTCP task** (`-DCONFIG_ASYNC_TCP_RUNNING_CORE=1`), and
  `lib/Storage/Storage.h:41-52` is explicit that taking the SD lock there "stalls every other
  connection on the device — including the SSE keep-alive". Listing a directory and deleting N
  files are both blocking, so **neither may run in its handler**.
- **Neither primitive existed.** `Storage.h` had no `remove` and no `openNextFile`; the only
  directory walk in the firmware was `photoStore::reconcileWithStorage`.

## 2. Active Objections

None.

## 3. Resolved Objections

- Field: preview lifetime
  Issue: `PreviewStore.h:62-67` states a thumb must never outlive its photo, but `previewStore`
  exposed only `clearAll(reason)` — no per-id eviction. Releasing photos without it leaves
  orphan thumbs occupying the very card the release was meant to free, so the release looks
  complete while returning less space than it claims.
  Proposal: `previewStore::evictBelow(before)`, called with the same bound as the photo release.
  Location: feature.md §2 Behavior ("nothing derived from a photo outlives it")
  Status: resolved

- Field: `PhotoIndexPage.latest`
  Issue: reporting the highest id from the directory listing would make a release
  indistinguishable from a counter restart — the card empties in both cases. They mean opposite
  things: one is normal, the other invalidates every id the client holds.
  Proposal: report `latest` from the durable NVS counter, never from the walk.
  Location: feature.md §2 Data Schema
  Status: resolved

**Pre-existing defects found on the way, repaired first and separately:**
`tests/unit/test_http_server` had not compiled since the async refactor (the capture seam
changed from `CaptureOutcome (*)(uint32_t&)` to `CaptureOutcome (*)()`), and nothing noticed
because `pio test` was wired into no gate at all. A suite nothing compiles is a suite that
quietly stops being true.

## 4. Implementation Plan

### 4.1 `lib/PhotoStore/`

`listIds(outIds, outSizes, max, outCount)` and `removeBelow(before, outDeleted, outFreed)`.

- Both walk `/photos` under `storage::SdLock` with `held()` checked, and both respect
  `storage::isSuspended()` — USB MSC owns the raw sectors and exclusion there is by ownership,
  not by the mutex (`Storage.h:29-39`).
- The name test is factored into one `idFromEntryName`, shared by the reconcile scan, the
  listing and the release. Three copies of "what counts as a photo" could disagree, and a
  disagreement would either hide files from the index or delete something that is not ours.
- Sizes come from the same walk: `entry.size()` is already in hand, and re-opening each file
  would be one card round trip per photo for nothing.
- `removeBelow` **collects then deletes**. Removing entries while walking the same directory
  handle is undefined on FAT, and a half-walked release would be silently partial — the caller
  would believe space came back.
- Both bounded by `cfg::PHOTO_INDEX_PAGE_MAX` / `PHOTO_RELEASE_BATCH_MAX` (64), stack arrays,
  no dynamic allocation. A directory walk must never size an allocation from what the card
  happens to hold. A client with more to release calls again — the operation is idempotent.
- `latestId()` reads the NVS counter. `reconcileWithStorage` only ever advances, so deleting
  files cannot walk the counter backwards.

### 4.2 `lib/PreviewStore/`

`evictBelow(before)` — cache slots under `MetaLock` first (a reader must never match a slot
whose thumb has just gone), then one walk of the thumb directory. Probing `exists()` per
candidate id was written first and rejected: `before` grows with the counter, so that is
thousands of round trips to find a handful of files. A pinned slot is made unmatchable rather
than freed, exactly as `clearAll` does — a reader holds its own pointer and length.

### 4.3 `lib/HttpServer/`

`GET /photos` and `DELETE /photos?before=<id>`, both deferring their card work to `tick()`.

- **One shared `PendingSdJob` slot**, not one each. Four single-slot tables would mean four
  resolve branches in `tick()` and four in `stop()` for no behaviour a shared one lacks. A
  second request while one is pending is answered `503 SD_BUSY`: a queue would only let a slow
  card grow a backlog of sockets.
- `GET /photos` is reached by branching inside `handleGetPhoto` on `url() == "/photos"`, not by
  a second registration. The prefix matcher already catches the bare URL, and adding a second
  `on()` would depend on which matcher the server consults first.
- `DELETE` joins `cors.setMethods(...)`. Without it a browser client fails the preflight and
  never sends the request — and the web E2E suite is the first thing that would see it.
- An unparseable query argument is treated as absent rather than rejected, matching how `?size=`
  already handles a value it does not know.

### 4.4 Memory and timing

Stack: two 64-entry `uint32_t` arrays per operation, ~512 B, on loopTask. No heap. Build after
the change: RAM 24.7%, Flash 37.1%. `storage_free` is sampled every 30 s
(`refreshSdFreeBytes`), so a release does not show there immediately — any test asserting on
freed space must wait rather than poll.

## 5. Commit Plan

1. `fix(esp32): compile the unit suites in the gate again` — pre-existing, lands first.
2. `feat(contracts): let the camera release collected photos`.
3. `feat(esp32): list the photos on the card, and release them`.

## 6. E2E Test Plan

### 03_robustness_and_limits/test_orphan_thumb_is_reaped.py — MUST BE UPDATED
Its docstring states "The device does not own deletion — a human removes photos over USB MSC
with the firmware not in control". This feature makes that false. The test's premise, not just
its assertions, needs rewriting against `DELETE /photos`.

### 02_nominal_capture/test_photo_index_lists_stored.py
- **User story**: the phone can discover what the camera holds.
- **State**: capture two photos over HTTP.
- **Assertions**: `GET /photos` answers 200, `latest` matches the newest captured id, both ids
  present with non-zero `bytes`, ordering descending.

### 03_robustness_and_limits/test_release_frees_the_card.py
- **User story**: collected photos stop occupying the camera.
- **State**: capture, fetch both at full size, `DELETE /photos?before=<newest+1>`.
- **Assertions**: `deleted` equals what was there; `GET /photos` shrinks; `latest` is
  UNCHANGED (the counter did not rewind); no thumb remains for a released id; a repeat call
  answers 200 with `deleted: 0`.

`preview_http.py` has only `get_photo` — a `delete_photos(ip, before)` helper is needed
alongside it, same never-raise-on-status contract.

## 7. Examples

- `lib/HttpServer/HttpServer.cpp` `handlePostCapture` — the pause/resume-from-`tick()` idiom
  both new routes copy.
- `lib/HttpServer/HttpServer.cpp` `handleGetPhoto` — suffix parsing without `pathArg()`, and
  why (`ASYNCWEBSERVER_REGEX` drags `std::regex` onto the target).
- `lib/PhotoStore/PhotoStore.cpp` `reconcileWithStorage` — the only pre-existing directory
  walk; `listIds` and `removeBelow` follow its locking and basename handling.
- `lib/PreviewStore/PreviewStore.cpp` `clearAll` — the pinned-slot rule `evictBelow` reuses.
- `lib/Storage/Storage.h:41-52` — why free space is sampled from `loop()` and never computed
  in a handler; the same argument forbids the card walks there.
