---
id: 2026-09-07-0038-07ac4987-photo-release
title: Photo release — the camera hands its photos to the phone and lets them go
spec: ui
status: agreed
objection_count: 0
created: 2026-09-07
---

# UI Review — Photo release

## 1. Verdict

**Feasible. No objections.** One consequence governs everything below and is worth stating
before any design: **once the camera has released a photo, the phone holds the only copy.**
Every mechanism that could quietly discard one has to go, and every claim the phone makes to
the camera has to be verifiable rather than believed.

## 2. Active Objections

None.

## 3. Resolved Objections

- Field: the archive's byte budget
  Issue: `PHOTO_ARCHIVE_MAX_BYTES` evicted oldest-first at 512 MB. Correct while the camera kept
  everything and an evicted photo cost a re-download; destructive the moment the camera
  releases, because the evicted copy is then the only one.
  Proposal: remove the budget and the eviction entirely. The free-space floor that already
  exists becomes the only bound — short of room the archive stops ACCEPTING, the camera keeps
  its copies because nothing confirms them, and the pipeline stalls visibly.
  Location: feature.md §1 ("the phone must never lose a photo it has accepted")
  Status: resolved

- Field: which photos are safe to evict
  Issue: the obvious alternative was a per-photo "the camera no longer has this" flag so
  eviction could skip those.
  Proposal: rejected. The camera releases everything the phone collects, so essentially every
  archived photo would carry the flag and the rule degenerates to "never evict" — while costing
  a persisted field that can drift from the truth. Deleting the mechanism says the same thing
  and cannot drift.
  Location: feature.md §1
  Status: resolved

- Field: device event subscription
  Issue: `AppShell` mounted a session only for `device.transport === 'bluetooth'`, which records
  how a device was ADDED. A device found by mDNS or entered by hand received no events at all,
  silently defeating announcement-driven fetching for those devices.
  Proposal: mount for every device; the session's internal guards already choose the transport.
  Location: feature.md §1 ("whichever way the camera announced it")
  Status: resolved

## 4. Implementation Plan

### 4.1 The claim — `services/photo-release.ts`

`safeUpTo(deviceId)` is the safety property of the whole feature.

- Reads **`listArchivedPhotos()` — the disk**. Not the index, not the engine's belief, not a
  store field. Everything else is a belief that can be wrong, and being wrong here destroys
  photographs.
- Returns a **contiguous run from the OLDEST photo**, and the contiguity is the point: the
  engine collects newest-first, so the phone normally holds a suffix, and a suffix can be
  claimed for nothing — "release below the top of what I have" would delete exactly the older
  photos not yet collected. One gap stops the claim there; a file that vanishes makes it
  retreat.
- Hidden photos neither count nor block: hidden means the user does not want it *here*, not
  that it is safe to destroy upstream.

`releaseCollected` issues `DELETE /photos?before=safeUpTo + 1` after a pass of full-photo
downloads, and only when the bound has moved. Per-photo would double the control traffic on a
device that answers one visitor at a time.

### 4.2 The client — `services/http.ts`

`releasePhotos` returns `null` on every failure, including the 404 a device predating the
endpoint answers. Releasing is housekeeping: nothing the user asked for depends on it, and a
throw would surface as a failure of the download that had in fact succeeded. A refused claim is
**not recorded**, or the phone would never ask again.

### 4.3 Announcement-driven fetch — `utils/status-effects.ts`

`requestPhotoPriority` joins `notePhotoCaptured` in `handleStatusToken`, the one path both
transports share, so BLE and SSE gain it together. Safe on every transport: in Bluetooth the
engine cannot run, so the id waits in the queue and is served FIRST when Wi-Fi returns —
the wanted behaviour, not a fallback, and no request is issued meanwhile.

### 4.4 Conventions

`yarn run check` per commit. All strings already exist — this feature adds no user-visible copy,
by decision: the full-resolution path was to be verified and finished, not given a new surface.

## 5. Commit Plan

1. `feat(ui): fetch the photo that was just announced`.
2. `feat(ui): never discard a photo to make room`.
3. `feat(ui): tell the camera what this phone now holds`.
4. `fix(ui): subscribe every device to its events, not just BLE ones` — separate, because it
   touches code this feature otherwise leaves alone.

## 6. E2E Test Plan

**Playwright** — `ui/tests/e2e/web/tests/library.spec.ts`, extended:
- **An announced photo arrives with pixels.** Inject a `PHOTO:<id>` into the SSE stream and
  assert the tile reaches "preview only" with no user action. This is the feature, end to end.
- **The release carries the right bound.** Route `DELETE /photos` and assert `before` equals one
  past the highest contiguously held id, and that nothing is sent when nothing is held.

Web cannot cover the full-resolution path at all — `canArchive()` is false there by
construction — so `safeUpTo` is always 0 in the browser and the release is never issued. That
half is covered by the unit suite and by hardware.

**Maestro** — no new flow. Android flows must be stateless-bench safe, and every assertion here
needs staged index and disk state.

**Hardware** (`./tests.sh e2e android hotspot`) — the only place the loop closes: capture, let
the phone collect, watch `GET /photos` shrink while `latest` stays put. `storage_free` is
sampled every 30 s, so an assertion on freed space must wait rather than poll.

## 7. Examples

- `ui/src/utils/status-effects.ts` — the one handler both transports feed; why the priority
  request belongs there and not in either session.
- `ui/src/utils/photo-archive.ts` header — why the archive has no size limit, stated where
  someone would go to add one back.
- `ui/src/services/photo-sync.ts` `canRun` — the runnable predicate the release inherits, so it
  is never attempted in Bluetooth mode.
- `ui/src/stores/photo-index-store.ts` `isCounterReset` — the "known id, different size"
  detector, which matters more now: releasing empties the card without rewinding the counter,
  so this is what still distinguishes a real reset.
- `ui/src/utils/photo-store-fs.ts` `listStored` — returns the uri from the walk rather than
  re-opening each file; `photoStore::listIds` does the same on the firmware side, for the same
  reason.
