---
id: 2026-09-06-2220-091cb283-photo-gallery
title: Photo library — browse the whole archive from the phone
spec: ui
status: agreed
objection_count: 0
created: 2026-09-06
---

# UI Review — Photo library

## 1. Verdict

**Feasible. No objections.** Four constraints shape the design and none of them is negotiable.

- **The device serves one connection at a time**, from `WebServer::handleClient` on
  `loopTask`, and its bounded wait for an in-progress preview stalls every other TCP request
  while it runs — already documented at `ui/src/screens/PhotosScreen.tsx:259-265`. The sync
  queue is therefore strictly serial, and it yields to anything the user asked for.
- **The device has no clock.** No `configTime`/SNTP in `esp32-s3/`, `RTC_DATA_ATTR` holds only
  `operationalBootCount` (`esp32-s3/src/main.cpp:23`), photos are `photo_<NNNNNN>.jpg`, and the
  only temporal field in either contract is `LogStreamEvent.time`, documented as
  *"Device uptime in milliseconds (millis())"* (`contracts/http/openapi.yaml:1028`). `ts` is
  therefore a **phone-side** field. See §3.
- **No new dependencies.** `ui/AGENTS.md:36` — and `react-native-gesture-handler` /
  `react-native-reanimated`, although present in `package.json`, have **zero imports in
  `src/`** and no `GestureHandlerRootView` in the tree (`ui/src/app/_layout.tsx:83` renders
  `<Slot />`, and `expo-router` injects that root only inside `StackView`). Everything is built
  from RN core plus `react-native-paper`.
- **jscpd and knip are commit gates** (`ui/.jscpd.json`: `minTokens: 50, threshold: 1`;
  `ui/knip.json` entry `src/app/**`). Two extractions are mandatory rather than optional, and
  no commit may leave an unimported file. See §4.7.

## 2. Active Objections

None.

## 3. Resolved Objections

- Field: the photo listing's timestamp
  Issue: the brief specified a device-supplied `ts` in "unix seconds, from the device". The
  device cannot produce it — it has no wall clock (evidence in §1), and the whole timeline
  (day sections, sticky headers, the scrubber) rested on that field.
  Proposal: drop `ts` from the wire entirely; the phone writes it once when it first learns of
  a photo and never rewrites it.
  Location: feature.md §2 Data Schema, §5 Open Questions
  Status: resolved

- Field: similar-photo grouping and the "sharpest frame" suggestion
  Issue: both need pixel access. There is no image-decode API available — no
  `expo-image-manipulator`, no `expo-gl`, no canvas on native — and RN `Image` exposes no
  pixel buffer. With phone-assigned timestamps, burst proximity also stops discriminating: a
  batch discovered in one pass shares a millisecond.
  Proposal: remove stacks, the similarity toggle, the triage screen and the "sharpest" badge
  from the feature.
  Location: feature.md §1
  Status: resolved

- Field: deleting photos
  Issue: there is no `DELETE` anywhere in `contracts/http/openapi.yaml`, and firmware is out of
  scope. A "delete" that states megabytes freed would read as "freed on the camera" while
  freeing nothing there, and the next refresh would relist every photo.
  Proposal: out of scope for this iteration; a later "free space on this phone" is a different
  promise and must be worded as one.
  Location: feature.md §5 Open Questions
  Status: resolved

**Avoided premise.** The brief listed `services/photo-index.ts` as a new file. Every typed HTTP
call in this app already lives in `ui/src/services/http.ts` with its zod schema at module top
and `withHttpRetries` around it (`postCapture`, `fetchCameraSettings`, `fetchStatus`). A
separate file would duplicate that frame for one call. `fetchPhotoIndex` goes in `http.ts`.

## 4. Implementation Plan

### 4.1 Contract

`contracts/http/openapi.yaml` gains one path, `GET /photos`, before `/photos/{id}` (line 124),
tag `Photos`. Response `PhotoIndexPage` — `{ latest, photos: [{ id, bytes }] }`, id-descending,
`additionalProperties: false` like every other schema here. Parameters `after` (return only ids
greater than this — covers both incremental refresh and descending paging with one knob) and
`limit` (default 200; the body is built in ESP32 heap). A full `example` is mandatory: Prism
serves examples, and that is what the web E2E suite sees.

**No `ts` field** (§3).

### 4.2 Data layer

| Module | Responsibility |
| --- | --- |
| `src/types/photo.ts` | `PhotoMeta { id, bytes }`, `DeviceIndex`, `PhotoBytesState`, `TimelineItem` |
| `src/stores/photo-index-store.ts` | Persisted index per device; `firstSeenTs` written once; counter-reset purge |
| `src/services/photo-bytes.ts` | Which bytes are on disk. Module store, **not persisted** |
| `src/utils/photo-store-fs.ts` (+ `.web.ts`) | Shared native FS primitives |
| `src/utils/photo-archive.ts` (+ `.web.ts`) | Byte-bounded full-photo store |
| `src/services/http.ts` | `fetchPhotoIndex` |

`DeviceIndex` keeps `photos` a **pure device mirror**, replaceable wholesale, with `firstSeenTs`
(id → ms) and `hiddenIds` alongside it. This is what makes "written once, never rewritten"
hold: a resync replaces `photos` without touching `firstSeenTs`, so a photo cannot be re-dated
to the day of the resync. Persist as `photos-store.ts:35-39` does —
`createJSONStorage(() => zustandStorage)` + `partialize`.

**Counter reset** extends the existing rule (`photos-store.ts:28-31`) with a second detector the
listing gives for free: `latest < prev.latestId` **or** a known id arriving with a different
`bytes`. The second catches the case monotonicity cannot — a wipe followed by *fewer* photos,
which `PHOTO_CACHE_MAX_AGE_MS` only backstops after seven days.

**`level` is never persisted.** It describes the filesystem, and the OS reclaims `Paths.cache`
at will (`photo-cache.ts:22`). Persisting it creates a value that can lie, costs ~10 MB of MMKV
writes per sweep (`persist` rewrites the whole blob per mutation — `logs-store.ts` documents
this), and would re-render every mounted cell on each bump. It lives in `photo-bytes.ts`,
resolved lazily by a synchronous two-stat probe on first read — the same trick
`PhotosScreen.tsx:244` already uses during render — with a `reconcile` pass scheduled after the
first commit, never on mount.

**zustand 5 trap:** it drives `useSyncExternalStore` directly and requires a stable snapshot. No
selector may allocate (`photos.filter(...)` loops). Selectors return the stable `DeviceIndex`;
components derive in a local `useMemo`.

### 4.3 Sync engine

`src/services/photo-sync.ts` is a **module-level singleton** — queue, in-flight controller,
backoff and pause state are mutable and never rendered. `src/hooks/use-photo-sync.ts` exposes
the driver and a `useSyncExternalStore` readout. `AppShell` mounts the driver once, above the
router, so filling survives navigation. `use-reduce-motion.ts` is the in-repo precedent for the
shape, including its "one subscription for the whole app" rationale.

Phases, strictly ordered: index → previews newest-first → fulls newest-first. Rules:

- **Serial, always**, with `PHOTO_SYNC_GAP_MS` between requests so `loopTask` gets air.
- **Reorder to prioritise, never abort.** `.part`-then-rename makes an abort a total loss, and
  a preview is ~90 ms of wire time; aborting to reorder costs more than it saves.
- **Single-attempt HTTP budget** for photo bytes. The default `withHttpRetries` budget
  (`HTTP_TIMEOUTS_MS` = 5/10/15/20 s plus three delays) would burn ~80 s **per photo** against
  an unreachable device. The engine's own `PHOTO_SYNC_BACKOFF_MS` is the retry.
- **`hold()`** around capture and control requests, so background filling never delays what the
  user asked for.
- Runs iff `AppState === 'active'`, Wi-Fi mode with an ip, `wifiState` `connected` **or**
  `error`, not paused, not held. The `error` tolerance is **verbatim `previewReachable`**
  (`PhotosScreen.tsx:93-97`): one failed `/health` probe is usually a blip, and tearing down
  mid-download discards every byte received.
- Resume token is `level` on disk, so a resume costs no bookkeeping and re-downloads nothing.

Visible ids reach the engine through `onViewableItemsChanged` → a **plain module call**, not a
setState: zero renders. The config/callback pair is created once via the `useState(() => ...)`
idiom (`PhotosScreen.tsx:118`), because RN throws on a changing `onViewableItemsChanged` and
`experiments.reactCompiler` is on (`ui/app.json:52`).

### 4.4 Timeline

`src/utils/photo-timeline.ts` is pure and React-free (precedent: `utils/log-grouping.ts`). One
pass produces the flattened `items`, a **prefix-offset array**, `headerIndices`, `totalHeight`
and the month ticks.

```
COLS = 4 ; GAP = 3 ; HEADER_H = 44
cell  = floor((listWidth - GAP * (COLS - 1)) / COLS) ; ROW_H = cell + GAP
getItemLayout = (_, i) => ({ length: offsets[i+1] - offsets[i], offset: offsets[i], index: i })
```

A **`FlatList` of pre-chunked rows**, not `SectionList`: the latter has no `numColumns`, and its
`getItemLayout` receives a per-section flattened index (`[header, ...items, footer]`) whose
arithmetic is the classic source of silent scroll drift. `stickyHeaderIndices` gives sticky day
headers on native *and* web (`react-native-web` implements it as CSS `position: sticky`), so
there is no `Platform` branch. Rebuild deps are the `DeviceIndex` identity, the measured width
and `hiddenIds` — **never selection, never `photo-bytes`**.

Within a day, order is **by id descending, not by `ts`**: a batch fetched in one pass shares a
millisecond, and the id is the only reliable capture order (contract-monotonic within a device
lifetime).

Tiles: hatched placeholder / preview with dot / preview. **Never regresses** and never shows a
spinner over a picture — same rule as `PhotosScreen`. One `accessibilityLabel` per tile; this
repo has **no `testID`** anywhere (`WifiManualForm.tsx:55`), so labels are the only selector for
both E2E suites.

### 4.5 Scrubber

Month ticks come from the prefix array, **never `onLayout`** — in a virtualised list `onLayout`
fires only for headers that have rendered, so the scrubber would lack offsets for exactly the
regions it exists to reach.

`PanResponder` from RN core, for the reasons in §1: an RNGH gesture in a tree without
`GestureHandlerRootView` **silently does nothing on Android**, and the drag drives
`scrollToOffset({ animated: false })`, a JS-thread call with nothing to move off it. The
thumb tracks scroll through `Animated.event` + `interpolate` — zero re-renders, and it is the
`Animated` API `jest.setup.ts` already mocks. The bubble label sets state only when it changes.

The rail is a **sibling** of the list in a `flexDirection: 'row'`, so its width is reserved. An
absolute overlay would put a transparent gesture region over the 4th column — the 4th photo of
every row.

### 4.6 Capture from the library

The FAB reuses the existing path: Wi-Fi ⇒ `postCapture`, Bluetooth ⇒ `ble.capturePhoto` plus the
`PHOTO:<id>` token. The strict per-mode split is documented at `PhotosScreen.tsx:77-86` and is
not re-derived — it is **extracted** into `src/hooks/use-photo-capture.ts` and consumed by both
screens, because duplicating ~50 lines would fail jscpd.

Two entry points feed new photos into the index, and both are needed:
1. the FAB's own success path;
2. `useDeviceBleSession.ts:233-241` — the app-wide `PHOTO:<id>` choke point, which already calls
   `setLatestPhotoId` and pushes the notification. Without it, a photo taken by pressing the
   button on the camera never reaches the timeline.

### 4.7 Conventions and gates

- Files kebab-case in `utils`/`hooks`/`stores`/`services`; PascalCase in `components`/`screens`
  — match the neighbours.
- Every string through `useLocale()`, added to `en.ts`, `fr.ts` **and** the hand-maintained
  `TranslationDictionary` type in `en.ts`, or `tsc` fails on `fr.ts`.
- `knip:files` fails on any file nothing imports: `photo-store-fs.ts` must land **before**
  `photo-archive.ts`, and `use-photo-capture.ts` in the commit that adds its second caller.
- Run `yarn run check` per commit, not per branch.

⚠️ **`ui/jest.setup.ts` mocks `react-native` as a hand-written object** with no `FlatList`, no
`SectionList`, no `PanResponder`, no `useWindowDimensions` (lines 8-80). A timeline test would
render nothing — `FlatList` as a host string never invokes `renderItem`. Extending that mock is
its own commit, validated by running all existing suites, because 15 of them share the file.

### 4.8 Tests

`utils/__tests__/photo-timeline.test.ts` (day sectioning, midnight, intra-day id order at equal
`ts`, prefix-offset exactness, header indices, month ticks) ·
`stores/__tests__/photo-index-store.test.ts` (incremental merge, **`firstSeenTs` not rewritten by
a resync** — the central test of the timestamp decision, both reset detectors) ·
`services/__tests__/photo-sync.test.ts` (seriality, previews before fulls, reorder without
abort, resume re-downloads nothing, `error` does not stop the queue, **no HTTP in Bluetooth
mode**, `hold()`, backoff) · `services/__tests__/photo-bytes.test.ts` ·
`utils/__tests__/photo-archive.test.ts` (never throws, byte eviction, free-space guard) ·
`screens/__tests__/library-screen.test.tsx` (three tile states, no regression, empty, Bluetooth).

`utils/__tests__/photo-cache.test.ts` and `screens/__tests__/photos-screen.test.tsx` must stay
green **with no modification** — they are the control on the two refactors.

## 5. Commit Plan

1. `docs(gallery): open the photo library feature` — branch, `feature.md`, `ui_spec.md`.
2. `feat(contracts): add the photo index endpoint` — `GET /photos`, spectral clean.
3. `refactor(ui): share the photo file-store basics` — `photo-store-fs`; cache tests untouched.
4. `test(ui): mock the list and gesture primitives` — `jest.setup.ts`; all suites green.
5. `feat(ui): keep full photos in a bounded archive` — `photo-archive` + web variant.
6. `feat(ui): read the device photo index` — `fetchPhotoIndex` in `services/http.ts`.
7. `feat(ui): remember every photo the device holds` — index store, first-seen, reset purge.
8. `feat(ui): track which photo bytes are on disk` — `photo-bytes` + reconcile.
9. `feat(ui): sync photos in the background` — engine, hook, `AppShell` mount.
10. `feat(ui): lay out photos on a timeline` — `photo-timeline.ts` + tests.
11. `feat(ui): browse the photo library` — screen, tile, day header, route, rail entry.
12. `feat(ui): jump through the archive with a rail` — scrubber.
13. `feat(ui): show sync progress in the header` — header, Online/Offline, pause.
14. `feat(ui): open a photo full screen` — viewer + priority fetch.
15. `refactor(ui): extract the photo capture hook` — `PhotosScreen` behaviourally unchanged.
16. `feat(ui): capture from the library` — FAB + both entry points.
17. `feat(i18n): add library strings` — en + fr + `TranslationDictionary`.
18. `test(ui): cover the library module` — §4.8.
19. `test(e2e): browse the photo library` — §6.
20. `docs(gallery): record the timestamp workaround` — `negotiation.log`.

## 6. E2E Test Plan

**Playwright** — `ui/tests/e2e/web/tests/library.spec.ts`, modelled on
`ui/tests/e2e/web/tests/capture.spec.ts`. That spec establishes the two mechanics this one
needs: the inline base64 `TINY_JPEG` (react-native-web fires `onLoad` only for bytes its decoder
accepts) and a **URL predicate** rather than a glob for `/photos/*` (`capture.spec.ts:81`), since
the two levels differ only by the `size` query parameter. Selectors are `accessibilityLabel`
only.

- **Archive renders** — day sections and tiles appear from a routed `GET /photos`.
- **A tile fills in** — placeholder → preview for the newest photo.
- **No full photo is requested on web** — the archive is a no-op there, so each
  such request would transfer 250-500 KB and store nothing.
- **The viewer opens** — full screen, with the level held in its footer.
- **Bluetooth issues no photo request at all** — route counting asserts zero calls
  to `/photos` and `/photos/*`.

The index goes through `window.fetch`, which the provisioning stub patches but
does not handle, so it falls through to the network where `page.route` sees it;
a photo is an `<img>` load that never went through `fetch` at all. Both are
routed on a URL predicate, not a glob.

⚠️ **Not covered here: "the timeline keeps its shape across a mode switch."** The
return to Bluetooth is disabled on web by design — Web Bluetooth only prompts on
a user gesture, and `settings-transport-switch.spec.ts` asserts that disablement
as intended behaviour. The claim is covered in
`screens/__tests__/library-screen.test.tsx`, which can construct a Bluetooth
device against a populated index directly.

**Maestro** — no new flow this iteration. Android flows must be stateless-bench safe (fresh
install *and* remembered device), and every library assertion beyond "the destination exists"
needs staged index state, which belongs in Playwright.

## 7. Examples

- `ui/src/screens/PhotosScreen.tsx:244` — synchronous cache probe during render; why a tile can
  paint the right bytes on its first frame.
- `ui/src/screens/PhotosScreen.tsx:259-265` — the one-connection-at-a-time constraint, stated
  where it was first hit.
- `ui/src/screens/PhotosScreen.tsx:93-97` — `previewReachable`; why `wifiState === 'error'`
  must not tear down an in-flight download.
- `ui/src/screens/PhotosScreen.tsx:339-364` — why load handlers must be identity-stable; the
  same trap applies to every tile in the grid.
- `ui/src/utils/photo-cache.ts:1-20` — the never-throws contract and why the web variant exists.
- `ui/src/stores/photos-store.ts:16-33` — counter-reset detection at its choke point.
- `ui/src/hooks/use-reduce-motion.ts` — module store + `useSyncExternalStore`; the engine's shape.
- `ui/src/screens/LogsScreen.tsx:93-97` — `FlatList` + `getItemLayout` precedent.
- `ui/src/utils/log-grouping.ts` — pure, React-free grouping util; `photo-timeline.ts` mirrors it.
- `ui/src/utils/export-logs.tsx` / `.web.tsx` — the platform-variant pattern.
- `ui/tests/e2e/web/tests/capture.spec.ts:81` — URL-predicate routing for `/photos/*`.
