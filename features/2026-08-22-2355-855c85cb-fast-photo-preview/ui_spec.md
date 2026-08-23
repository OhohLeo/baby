---
spec: ui
id: 2026-08-22-2355-855c85cb-fast-photo-preview
title: Fast photo preview — show a picture in under a second — UI Review
created: 2026-08-23
status: agreed
objection_count: 0
---

# UI Review — Fast photo preview

## 1. Verdict

**Feasible — agreed, and reconciled against `esp32_spec.md` in text.** All seven objections
across three rounds are resolved (§3). Round 2 settled two divergences from the firmware spec
(the `X-Photo-Size` header name and the preview cache TTL) and reversed this spec's reveal ruling
once O-6 guaranteed both layers come from the same captured frame. Round 3 re-read
`esp32_spec.md` end to end, which deleted a mechanism, corrected the size figures this spec
reasons from, and strengthened two citations — recorded in §3.

The two-tier display is implementable with **no new npm dependency** (`expo-file-system`
`~57.0.2` and `expo/fetch` are both already present), no new design-system token, and no breaking
change to an existing flow.

**Both levels are implemented and tested. The full-resolution leg's default is off** —
`LOAD_FULL_PHOTO` in `src/constants/photos.ts`, see §4.4b. The contract is unchanged and the
capability is in the shipped binary; enabling it is a default flip, not future work. One resolution — O-4's `X-Photo-Size` response header — changes *how*
the preview leg is fetched, because the mechanism `@main` directed for the download cannot read
response headers; §4.3a records the conflict and the resolution taken.

Three findings drive the whole review. All were verified against the installed versions in
`ui/package.json`, not from memory.

### Finding A — on web, the photo is not an `<img>`, and it never was

`react-native-web@0.21.2`'s `Image` does **not** render the pixels in an `<img>`. It renders a
`<View>` whose CSS `background-image` is the URL
(`node_modules/react-native-web/dist/exports/Image/index.js:190`, applied to the inner `View`
at `:270-277`). The `<img>` that *is* in the DOM is created only so the browser context menu and
`alt` text work (`:193-200`) and is styled `opacity: 0, zIndex: -1` (`:328-334`).

Consequence for the design brief's item 4: the sentence "the browser's native progressive paint
in an `<img>` shows through" does not describe this app. There is no visible `<img>`. Whether
Blink/Gecko incrementally repaint a *CSS background-image* as its bytes stream in is engine
-internal, unspecified, and not assertable from Playwright. **This spec does not promise
byte-level progressive paint on web.** See §2 O-3.

### Finding B — the `opacity: 0` hide is still worth removing, for a different and provable reason

`shouldDisplaySource = state === LOADED || (state === LOADING && defaultSource == null)`
(`Image/index.js:180`) — with no `defaultSource`, RNW sets `backgroundImage` to the real URL
**from the first render of the loading state** (`:187-190`). So when the browser already holds
the bytes (HTTP cache, or a same-session re-mount), the picture is paintable in the **first
frame**. Today `PhotosScreen.tsx:385` applies `styles.imageHidden` (`opacity: 0`,
`position:'absolute'`, `:459`) for the whole of `previewState === 'loading'` and shows a spinner
instead — so a cached photo is deliberately hidden behind a spinner until `onLoad` fires.

That is the real, verifiable content of `feature.md` §1's third bullet, and it is worth fixing.
It is **not** progressive painting; it is "stop hiding bytes we already have".

Two caveats that this spec respects:
- `ImageUriCache.add()` is called **only** from `ImageLoader.prefetch`
  (`node_modules/react-native-web/dist/modules/ImageLoader/index.js:128`) — the `Image` component
  never populates it. So `ImageLoader.has(uri)` is `false` on a plain re-mount and the component
  still starts at `LOADING`; only the browser's own HTTP cache makes the first frame paint.
- The effect calls `ImageLoader.load()` unconditionally on every mount (`:229-233`), which issues
  a request even when the bytes are cached. With the contract's `Cache-Control: no-cache`
  (`contracts/http/openapi.yaml:181-187`, firmware `HttpServer.cpp:274`) that request is a
  conditional GET → `304`. See §2 O-2.

**Two uses of `opacity: 0` that must not be confused.** The two-layer design (§4.4) makes the
*top* layer transparent until its `onLoad` — that is a deliberate **reveal gate** and it stays.
`styles.imageHidden` (`PhotosScreen.tsx:385,459`) is a **load-hide** on the *only* layer there is,
and it goes. Same CSS property, opposite intent. Anyone who "keeps `imageHidden` for consistency"
will hide the bottom layer too and reintroduce the spinner-over-a-cached-photo this finding is
about. The rule is one sentence: **the bottom layer is never hidden; the top layer is hidden until
it has pixels.**

### Finding C — on Android there is no partial render at all, and never can be

RN `Image` on Android is Fresco-backed: the view receives a decoded `Bitmap`, and
`onLoad` fires after that bitmap is attached. Fresco *has* progressive-JPEG support, but it is
**off by default**, is enabled through `ImagePipelineConfig.setProgressiveJpegConfig()` — which
React Native does not expose to JS or to an Expo config plugin — and it only does anything for
JPEGs that are **encoded progressively**. The ESP32-S3 hardware JPEG encoder emits **baseline**
JPEG. Two independent blockers, either of which is sufficient.

**Stated plainly, as `feature.md` §3 asks: byte-level progressive display is impossible on
native, and unspecified/untestable on web. The two-tier swap IS the progressive mechanism on
both platforms.** The app must not promise anything else, and §6 must not try to assert it.

**Ruling: "let the picture fill in as it arrives" is subsumed by the two-layer design and MUST
NOT also be implemented.** Once a preview is on screen, the full-res layer sits behind
`opacity: 0` until it has decoded — so even on an engine that would incrementally paint a
background-image, that painting is deliberately invisible, and it should be. Progressive paint
only ever competed with an *empty* card; against a complete picture it is strictly worse (a
half-drawn frame fighting a whole one). Shipping both would mean a top layer half-painting over a
good bottom layer, which is the exact glitch the layering exists to prevent. Where the review
brief and `feature.md` §1 ask for both, take the layering and drop the progressive item — with
the one carve-out in the "two uses of `opacity: 0`" note above, which is a separate change with a
separate justification.

### Position on the precedent this feature reopens

`remote-photo/ui_spec.md:400-407` rejected "fetch-then-data-URI" and stated the JPEG must never
be held in JS. **That reasoning is still correct, and this spec does not overturn it — it
satisfies it.**

Unpacked, the precedent bundles two separate claims:

1. *Do not buffer the JPEG on the JS heap.* Written for a 250 KB–1 MiB full photo. At 6–14 KB a
   preview this is no longer a memory argument — such a `Uint8Array` is noise next to a decoded
   320×240 RGBA bitmap (~300 KB) the platform allocates anyway.
2. *Do not route it through a data URI.* This is **size-independent and still absolutely
   binding**: base64 inflates by 4/3, the string is retained by React state for as long as the
   element is mounted, and on web a `data:` URI defeats the browser HTTP cache entirely
   (`ImageUriCache.has()` short-circuits to `true` for `data:` — `ImageLoader/index.js:12-16` —
   which papers over the fact that nothing is actually cached across a reload).

The design brief's item 3 says "`fetch` the ~25 KB preview in JS, write it under the cache dir"
(the real figure is smaller still — see below).
**Rejected as written, and replaced by something strictly better**: `expo-file-system`'s
`File.downloadFileAsync(url, destination, options)` streams the response body **into the target
file at the native layer** — the package's own type doc says so verbatim ("On Android, the
response body streams directly into the target file",
`node_modules/expo-file-system/build/File.d.ts:20-24`). Zero bytes cross into JS. The
precedent is honoured *literally*, not merely argued around, and we avoid RN's `fetch`
binary-body weakness (`Response.arrayBuffer()` on RN goes through a Blob/base64 round trip)
into the bargain.

So: **yes to a preview disk cache; no to holding preview bytes in JS.**

### What the disk cache is and is not for

It does **nothing** for `feature.md` §4's headline criterion. A photo that was just captured has
never been cached. The under-a-second number is bought entirely by the device serving a 6–14 KB
preview instead of a 250–500 KB full photo (`esp32_spec.md` §4.11 and its `[PREVIEW]` log sample,
which records 9 218 bytes for a 1600×1200 → 200×150 downscale; `wifi-ap-photo.yaml:66-74`
separately measured a 70 608-byte full photo at a smaller sensor framesize). The
cache exists only for AC 5 (re-open). Nobody should read §4.3 as the speed mechanism.

Note also that AC 5 says "already seen **in this session**", while §1 says "a picture already
received should reappear immediately" with no session qualifier. §4.3 satisfies the stronger
reading on native; §4.7 states what web can and cannot do.

### Latency budget

The `ui_spec` template's **≤500 ms** constraint is read exactly as `remote-photo/ui_spec.md:59-66`
read it: a **UI-responsiveness** budget, not a round-trip budget. Every control reacts within the
frame it is tapped in; the device work and the two image legs sit behind explicit client-side
timeouts (§4.5). `feature.md`'s "under a second" is a *device+link* number that no code in `ui/`
can guarantee and no test in this repo currently asserts — see §4.8 for the position on that.

### What lands cleanly, with no argument

- `photoUrl` (`src/utils/photos.ts:36`) is a pure two-line helper with its own unit test file;
  adding a level-of-detail parameter is additive and non-breaking.
- `PhotosScreen.tsx` is the only `<Image>` render site in the app (verified), so the two-tier
  change is contained to one screen plus two new pure modules.
- `expo-file-system` needs no new config-plugin entry (it has no `app.json` plugin requirement)
  and no new Android permission — the cache directory is inside the app sandbox.
- `ui/plugins/with-local-http.js` already permits cleartext to **every** host via a permissive
  `<base-config>`, so `downloadFileAsync`'s OkHttp request to `http://<device-ip>/…` is covered
  by exactly the same policy the `<Image>` load uses today. No plugin change.

## 2. Active Objections

**None.** Round 1's six objections and round 2's one are all resolved and recorded in §3.

Round 3 re-read `esp32_spec.md` end to end before agreeing — the process `@ui` proposed and
`@main` adopted. That re-read closed both known divergences **in text** and corrected four things
in this spec; see §3 *Round-3 sibling reconciliation*.

## 3. Resolved Objections

- Field: `feature.md` §2 *Data Schema* — "Retrieval of a stored photo gains an optional **level
  of detail**"
  Issue: the contract never says **where** the selector lives. If it is expressed as a request
  header (or any form of content negotiation on the same URL), every image cache the app relies
  on breaks, because all of them key strictly on the URL and none of them can be told about
  `Vary`: the browser's `background-image`/`<img>` fetch (RNW never sets request headers —
  `ImageLoader.load` only assigns `image.src`, `ImageLoader/index.js:101-119`), Fresco's Android
  disk cache (keyed on the URI), and the on-disk cache in §4.3. The two representations would
  collide on one cache entry and the app would show a preview where the full photo is expected,
  or vice versa — non-deterministically. The app also has **no** way to set a request header on
  the `<Image>` path at all, so a header-based selector is not merely bad, it is unreachable
  from the full-res leg.
  Proposal: pin the selector as a **URL query parameter** on `GET /photos/{id}` —
  `?size=preview`, with the parameter **absent** meaning `full`. Absent-means-full keeps every
  existing URL byte-identical, so existing cache entries, the Prism mock, the Playwright route
  glob (`capture.spec.ts:74`) and old clients are all untouched. Add it to
  `contracts/http/openapi.yaml` as an `in: query`, `required: false`, `enum: [full, preview]`
  parameter.
  Location: feature.md §2 Data Schema / Transport
  Resolution: **granted as proposed.** `?size=preview` with the parameter absent meaning `full`,
  pinned in `contracts/http/openapi.yaml` as `in: query`, `required: false`,
  `enum: [full, preview]`. URL-based keying now works uniformly across Fresco, the browser HTTP
  cache and the on-disk cache, and no path depends on a header the `<Image>` loader cannot set.
  Status: resolved

- Field: `feature.md` §4 acceptance criterion 5 — "Re-opening a photo already seen in this
  session displays it without fetching it from the device again"
  Issue: **not achievable on the web build**, because the contract itself forbids it.
  `GET /photos/{id}` is served with `Cache-Control: no-cache`
  (`contracts/http/openapi.yaml:181-187`; firmware `esp32-s3/lib/HttpServer/HttpServer.cpp:274`),
  which instructs the browser to revalidate on **every** use. On web the app cannot substitute
  its own cache: `expo-file-system` is a warn-only stub there — `new File(...)` just
  `console.warn`s and `downloadFileAsync` resolves to `undefined`
  (`node_modules/expo-file-system/src/ExpoFileSystem.web.ts:1-10,57-60`) — so the browser HTTP
  cache is the *only* mechanism, and `no-cache` turns every re-open into a conditional GET
  against a single-connection HTTP server. The criterion therefore fails on web as written.
  Within one device lifetime the photo identifier is NORMATIVE-ly per-photo, never reused and
  never overwritten (`remote-photo/feature.md:93-97`), so a revalidation inside that window can
  never discover anything.
  Proposal: **`Cache-Control: private, max-age=300`** on the preview level, and say so in
  `feature.md` §2 *Data Schema*. The full level may keep `no-cache` unchanged. Five minutes is
  chosen deliberately, not as a compromise: AC 5 asks only for re-open "**in this session**", and
  a navigate-away-and-back happens in seconds, so a short window buys the entire stated
  requirement at zero network while any staleness self-heals on its own within five minutes.
  If the objection is rejected outright and `no-cache` stands, amend AC 5 to record what web
  actually costs — one conditional GET, ~100 bytes, no body — which is visually instant once
  `styles.imageHidden` is gone (§1 Finding B) but is still a request to the device.
  Location: feature.md §2 Data Schema, §4 criterion 5
  Resolution: **granted as originally proposed — `Cache-Control: private, max-age=300`** on
  preview responses; the full level keeps `no-cache`. `public` and `immutable` are both rejected,
  as `@esp32` argued. Two intermediate values were considered and dropped: `max-age=60`
  (`esp32_spec.md`'s figure) is too short to serve AC 5, since a user switching screens and back
  is routinely past it and would refetch; `max-age=86400` briefly stood in this spec on an
  unreviewed instruction and is withdrawn — 24 h leaves a window in which a web client shows a
  stale preview after an NVS/SD reset with no app-managed cache able to purge it, and `@ui`'s own
  `thumbOnly` state is exactly that case. 300 s covers the realistic re-open window and bounds
  staleness to five minutes. See §4.10.
  Status: resolved

  > **Explicitly NOT proposing `public, max-age=31536000, immutable`.** That variant was
  > considered and is withdrawn on `@esp32`'s objection, which is correct and which `@ui` had
  > under-weighted: photo ids are unique per *(device, NVS epoch, SD card)*, not absolutely —
  > erase NVS or swap the card and `/photos/0` becomes a different picture. `public` is also
  > wrong for a private local-network device with no origin isolation from other things on the
  > LAN. The client-side reason to refuse it is separate and just as strong: a year-long
  > `immutable` entry lives in the **browser** cache, where the app has no handle on it — there
  > is no eviction API, and a reload does not drop it. It would convert a staleness bug the app
  > *can* fix (§4.3's monotonicity invalidation) into one it cannot fix at all, on the one
  > platform that has no cache of its own. See §4.10 for the full client-side ruling on which
  > paths this header actually affects.

- Field: `feature.md` §1 third annoyance and §4 acceptance criterion 7 — "Where the platform
  paints an image as it arrives, the app no longer hides it until fully loaded"
  Issue: the premise is factually wrong for both targets, and the criterion as phrased can never
  fail, so it cannot be validated. On Android, RN `Image` is Fresco-backed and renders only a
  fully decoded bitmap; Fresco's progressive-JPEG path is off by default, is not reachable from
  JS or from an Expo config plugin, and requires progressively-*encoded* JPEG, which the ESP32
  hardware encoder does not produce (§1 Finding C). On web, RNW paints the photo as a CSS
  `background-image` on a `<View>`, not in the `<img>` — the `<img>` in the DOM is
  `opacity: 0`, a11y-only (§1 Finding A). Incremental painting of a background-image is
  engine-internal and not assertable in Playwright. Left as written, criterion 7 is a criterion
  that is satisfied by doing nothing, and `@e2e-web` will have nothing to write.
  Proposal: replace criterion 7 with the behaviour that is real, valuable and testable:
  *"When the app already holds a decodable copy of a photo, it is shown in the first frame
  rather than behind a loading indicator; and once any picture is on screen it is never
  replaced by a loading indicator."* That is precisely what removing `styles.imageHidden`
  (`PhotosScreen.tsx:385,459`) achieves (§1 Finding B), and it is assertable. Correspondingly,
  drop "Where the platform can paint a picture as it arrives … It should let the picture fill
  in" from §1 and state instead that the two-tier swap is the progressive mechanism.
  Location: feature.md §1 (third annoyance), §4 criterion 7
  Resolution: **granted.** The false premise is dropped from `feature.md` §1 and criterion 7 is
  reworded to the assertable form. §1's "Ruling" paragraph and §4.4 implement the replacement:
  a decodable copy paints in the first frame, and nothing on screen is ever replaced by a
  loading indicator.
  Status: resolved

- Field: `feature.md` §2 *Behavior* — "If one cannot be produced for a particular photo, the
  device serves the full photo instead — the user must never meet an error that only exists
  because of this feature."
  Issue: the intent is right, the mechanism as specified makes the app **slower than today** in
  exactly the case it is meant to protect. The fallback is, by construction, *indistinguishable*
  from a successful preview: same status, same content type. The app would therefore download
  the full photo once as the preview leg and then a second time as the full leg — two full
  streams over a single-connection server (`HttpServer.h:55`, `WebServer::handleClient` on
  loopTask) where today there is one. The same thing happens against **any firmware that predates
  this feature**, which will simply ignore an unknown query parameter and return the full photo —
  so this is not a rare path, it is the entire installed base during rollout. The app cannot
  detect it: `downloadFileAsync` exposes no response headers (only `DownloadProgress.totalBytes`
  from `Content-Length`, `NetworkTasks.types.d.ts:1-12`), and the `<Image>` path exposes none at
  all.
  Proposal: make the served level self-describing in the **validator the contract already
  returns**. Pin the preview level's ETag to a distinct prefix — e.g. `"s<id>-<size>"` for the
  reduced level against today's `"p<id>-<size>"` (`HttpServer.cpp:271-272`) — and state in
  `feature.md` §2 that *a response to a preview request carrying a full-level validator means the
  device served the full photo*. The app then reads that validator on the one leg where it can
  (the native download, §4.3, which can use a plain `HEAD`-free conditional-less request through
  `expo/fetch` if a header read is needed) and **skips the second request entirely**, displaying
  the bytes it already has. Cheaper alternative if the firmware prefers: answer a preview request
  it cannot satisfy with a `302` to the un-parameterised URL, which is equally self-describing and
  costs the device nothing.
  Location: feature.md §2 Behavior
  Resolution: **granted, by response header rather than by validator or redirect.** The device
  returns **`X-Photo-Size: preview | full`** on every photo response — both levels, so the client
  can confirm `preview` as well as detect `full` — and a client that asked for `preview` and reads
  back `full` suppresses the second request. `302` is explicitly rejected: an extra RTT on SoftAP
  costs more than it saves. `feature.md` §2 *Behavior* now additionally requires the substitution
  to be client-detectable, and counts old firmware ignoring the query parameter as the same
  substitution.

  *Header name — corrected in round 2.* This spec briefly carried `X-Image-Tier`, a name `@ui`
  invented while acting on an instruction that did not come from `@main`. `esp32_spec.md`
  independently specified `X-Photo-Size` (`:298,319,982,997,1088`, constant
  `HTTP_HEADER_PHOTO_SIZE`). **`X-Photo-Size` wins** and is now used throughout: it matches the
  contract's own vocabulary (`?size=`, values `full`/`preview`), where "tier" is a word the
  contract never uses. Recording the near-miss because of how it would have failed — the firmware
  emitting one name and the app reading another means the O-4 detection never fires and every
  request silently falls through to the `Content-Length` heuristic, which *looks* like it is
  working. That is worse than having no header, and no test would have caught it.
  Internally the two layers are still named `thumb`/`full` per §4.0; only the wire vocabulary is
  `preview`/`full`.

  **This resolution changes §4.3's mechanism: see §4.3a.** `File.downloadFileAsync` does not
  expose response headers, so the preview leg cannot both use it and read `X-Photo-Size`.
  Status: resolved

- Field: `feature.md` §2 *Data Schema* — "Both levels are ordinary JPEG images of the same scene.
  Only the amount of detail and the resulting size differ."
  Issue: this does not pin the **aspect ratio**, and AC 2 depends on it. The preview card is a
  fixed box (`PhotosScreen.tsx:439-445`: `minHeight: 220`, `aspectRatio: 4/3`,
  `overflow: 'hidden'`) and both tiers render with `resizeMode="contain"`. `contain` letterboxes
  to the *image's* aspect ratio, so if the reduced level is produced at a framesize with a
  different ratio than the archived photo (e.g. UXGA 1600×1200 = 4:3 downsampled to HQVGA
  240×176 ≈ 15:11), the picture will visibly jump position and change size at the swap. That is
  the "visible … layout jump" AC 2 forbids, and no amount of app-side work can hide it — the app
  cannot know the full photo's dimensions before it has decoded it.
  Proposal: add one NORMATIVE line to §2 *Data Schema*: *"the preview MUST have the same aspect
  ratio as the full photo (within one pixel of rounding)."* This is free for the firmware — it
  only constrains which framesize the reduced level is produced at.
  Location: feature.md §2 Data Schema
  Resolution: **granted.** `esp32_spec.md` pins that the downscale (`JPG_SCALE_2X|4X|8X`)
  strictly preserves the source sensor aspect ratio, with no cropping and no anamorphic
  stretching. `resizeMode="contain"` therefore letterboxes both layers identically and the swap
  is geometrically neutral.
  Status: resolved

- Field: `feature.md` §2 *Data Schema* — "Both levels are ordinary JPEG images of the same
  scene"; §2 *Transport* — "a photo has one identity and two representations"
  Issue: `@esp32` is considering producing the preview from a **second sensor grab at QVGA**
  rather than by downscaling the captured frame. Then the two "representations" are two
  different photographs, ~300 ms apart, with independently converged AE/AWB. `@ui` rules that
  **unacceptable as the contract stands**, on three grounds, in increasing order of severity:
  1. *Presentation.* Neither available reveal style survives it. A cross-fade superimposes two
     different moments at 50% opacity — visible ghosting, read by users as a rendering fault. A
     hard cut between two different exposures is a whole-frame brightness step, which is a
     "visible flash" in the only sense AC 2's plain English can mean. §4.4 picks the hard cut as
     the lesser evil, but it is choosing between two defects.
  2. *Correctness.* The user is told they are looking at their photo. They would be looking at a
     picture that is not in the archive and never will be — and for a baby monitor, 300 ms is
     exactly the interval over which the thing being monitored moves. The preview would routinely
     show a pose that the stored photo does not contain, and then silently swap it away. That is
     not "one identity, two representations"; it is two photos sharing an id, which also
     undermines the immutability §4.3 and O-2 both key off.
  3. *It probably defeats the feature's own goal.* Re-running AE/AWB after a framesize change is
     the slow part of an ESP32 capture — plausibly 200–500 ms, a large fraction of the
     under-a-second budget — whereas downscaling an already-captured buffer costs tens of
     milliseconds. A second grab risks spending the latency win on producing the thing meant to
     deliver it.
  Proposal: add one NORMATIVE line to §2 *Data Schema*: *"the preview MUST be derived from the
  same sensor frame as the full photo (a downscale and re-encode of the captured buffer), not
  from a separate exposure."* If `esp32_spec.md` demonstrates that is not achievable within the
  memory budget, then this is not a firmware detail to be absorbed silently — `feature.md` must
  say the two levels may be different moments, and `@ui` will re-review, because the app would
  then have to stop layering them and present the preview as an explicitly labelled live check
  rather than as the photo. That is a different feature and should be negotiated as one.
  Location: feature.md §2 Data Schema / Transport
  Resolution: **granted in full.** `esp32_spec.md` locks both tiers to the *same captured sensor
  framebuffer*; a second capture pass is strictly forbidden, on the temporal-drift (~300 ms) and
  AE/AWB-divergence grounds raised here. The preview is now genuinely the same photograph, so
  the identity/immutability arguments underpinning §4.3 and O-2 hold. It also **reverses `@ui`'s
  round-1 reveal ruling**: the instant flip was chosen as the lesser of two defects under a
  second-grab preview, and with an identical frame guaranteed a short cross-fade is now the better
  transition. See §4.4.
  Status: resolved

- Field: `feature.md` §4 acceptance criterion 7 (as amended) — "The app never hides a picture it
  already holds. If a photo is already available locally, it is on screen **in the first frame the
  screen renders**, with no spinner in front of it."
  Issue: the first sentence is exactly right and `@ui` confirms it. The second is not achievable
  on either platform as literally written, and it is written in a form an E2E author will try to
  assert literally. **On web:** react-native-web's `Image` initialises its state to `IDLE` unless
  `ImageLoader.has(uri)` is already true (`Image/index.js:161-169`), and with `IDLE`
  `shouldDisplaySource` is false (`:180`), so `backgroundImage` is `null` on the **first** render
  (`:187-190`). The URL is only applied on the second render, after the `useEffect` at `:225-262`
  sets `LOADING` — and `useEffect` runs *after* paint. So there is genuinely one painted frame
  with an empty card. `ImageUriCache` is populated **only** by `Image.prefetch`
  (`ImageLoader/index.js:128`), never by the component itself, so a plain re-mount never hits the
  fast path. **On Android:** Fresco decodes on a background thread and attaches the bitmap when it
  is ready — there is no synchronous path to a first-frame paint even for a `file://` URI that is
  already on disk. Neither platform can honour "first frame" for a cold mount; §4.4a specifies the
  closest achievable behaviour, and it is very close, but it is not frame-one.
  Proposal: keep the first sentence verbatim and soften the second to what is both true and
  assertable — *"If a photo is already available locally, it is shown as soon as the platform can
  decode it and no loading indicator is ever displayed in front of it."* The testable form is then
  "`photos.loading` never becomes visible", which is what §6 scenario 3 already asserts and what
  both platforms can meet. If `@main` prefers to keep "first frame", `@ui` needs it recorded as
  aspirational and explicitly non-assertable, so nobody writes a frame-accurate test that flakes
  and then gets "fixed" into asserting nothing.
  Location: feature.md §4 criterion 7
  Resolution: **accepted in full by `@main`.** AC 7 now reads: *"The app never hides a picture it
  already holds. If a photo is already available locally, it is shown as soon as the platform can
  decode it, and no loading indicator is ever displayed in front of it."* That is exactly the
  wording `@ui` asked for. The assertable form is "`photos.loading` never becomes visible"
  (§4.4a, §6 scenario 3), and §4.4a specifies the three mechanisms that deliver it — deleting
  `styles.imageHidden`, seeding `ImageUriCache` via one `Image.prefetch`, and the structural
  guarantee that the card never regresses to a spinner once a layer is up.
  Status: resolved

### Round-3 sibling reconciliation

`@ui` re-read `esp32_spec.md` in full before setting `agreed`. Both round-2 conflicts are closed
in text, not just in intent: `private, max-age=300` (`esp32_spec.md:286,354,1130,1273,1333`,
constant `HTTP_PREVIEW_CACHE_CONTROL`) and `X-Photo-Size` (`:316,329,350,954,968`). The re-read
also changed four things here, which is the argument for the practice:

1. **The `Content-Length` heuristic is deleted.** `esp32_spec.md:975-981` emits `X-Photo-Size` on
   both levels and on **200 and 304**, and states that its absence means pre-feature firmware —
   which returns the full photo. So "absent ⇒ full" is exact where a threshold was only probable,
   and the threshold could misfire on a dark, high-compression full photo under old firmware,
   triggering the very double-fetch O-4 exists to prevent. `PHOTO_SIZE_HINT_BYTES` is gone. A
   third level state, `'unknown'`, now covers the genuinely header-blind fallback path (§4.3a) —
   without it, "absent ⇒ full" would have suppressed the full leg on every request and left the
   app permanently at preview resolution.
2. **Preview and full sizes corrected.** Preview is **6–14 KB**, hard-capped at 32 KB by the
   device's `PREVIEW_MAX_BYTES` (`:430`), at 200×150 (UXGA) or 256×192 (QXGA) — both exactly 4:3,
   so O-5 is satisfied concretely against this card's `aspectRatio: 4/3`. Full is **250–500 KB**.
   `@ui` had been reasoning from ~25 KB and ~70 KB. At the ~0.9 Mbit/s `esp32_spec.md` §1 measures
   for SoftAP, this makes the win **larger** than claimed: ~90 ms to first picture against
   2.2–4.4 s. It also means the preview is genuinely low-resolution — 200×150 upscaled into a card
   ≥220 px tall is visibly soft — which is expected, and which makes the cross-fade more valuable
   because the soft→sharp delta is large.
3. **The sequential-not-parallel decision gains a stronger citation.** The preview handler's
   bounded wait for an in-progress preview (`HTTP_PREVIEW_WAIT_TIMEOUT_MS = 1500`, `:370`) runs
   inside `WebServer::handleClient()` on loopTask and stalls every other TCP request for its
   duration. A parallel full-res request would queue behind that stall by construction. On expiry
   the device serves the full photo, which surfaces as an ordinary O-4 substitution the app
   already handles.
4. **The cross-fade reversal is independently confirmed from the firmware side.**
   `esp32_spec.md` §4.5.4 states that under the primary mechanism the two representations are
   "pixel-for-pixel the same exposure of the same instant — so a straight cross-fade is safe and a
   colour-matching step is unnecessary", and that the guarantee is lost if the second-grab
   mechanism is ever adopted. That is exactly the conditional §4.4 records.

No remaining divergence between the two specs is known to `@ui`.

### Round-4 note — the full-resolution leg's default, and merge fallout

No objection. Two records, because both change what a reader of this spec should expect.

**1. `LOAD_FULL_PHOTO` defaults to off (§4.4b).** The contract is unchanged: `feature.md` still
asserts the full photo reaching the screen, and this spec still specifies that leg normatively.
What changed is a default in shipped code. `@ui` accepts it without objection — the requester
owns the latency/quality trade, the archive is untouched, and the leg is one line from live.

Two things `@main`'s brief did not cover, both found while implementing:

- **The error branch strands too, not just the success branch.** The brief flagged that a settled
  thumb would pin in `thumbLoading`. A *failed* thumb has the same defect for the same reason:
  the old condition `thumb === 'failed' && full === 'failed'` can never be met while `full` stays
  `'idle'`, so the card spins forever instead of reaching `'error'`. Both are fixed by keying on
  `fullLegRuns` (§4.4b).
- **Nine screen tests exercise the full leg, not six.** The brief named six by line; three more
  (`surfaces an error only when BOTH levels fail`, the handler-identity guard, and the thumb
  timeout) reach for the second layer and fail without it. All nine now force the flag on.

**2. The web suite cannot cover the flag-on path.** `LOAD_FULL_PHOTO` is compiled in, so a
browser test cannot flip it; the four affected Playwright scenarios were rewritten to assert the
shipped default rather than dropped, and jest carries the flag-on coverage. If `@main` wants the
flag-on path covered end to end, the mechanism is an `EXPO_PUBLIC_LOAD_FULL_PHOTO` env read
(Expo inlines `EXPO_PUBLIC_*` at build time, so the E2E image could build with it on). `@ui` did
not do this unprompted: it adds a configuration axis nobody asked for, and it changes "default"
into "default unless the environment says otherwise". Raised in `negotiation.log` for a decision.

**3. The Android hardware photo flow was deleted by the hotspot merge** (`b80a130`) and not
replaced. See §6. Not caused by this feature; logged.

## 4. Implementation Plan

Updated for the §3 resolutions. Written so it can be executed without re-deriving it. Every path
and line number below was verified in the tree at review time.

### 4.0 Naming: two tiers, one card

"Preview" is already the name of the **card** across the whole app — `photos.previewLabel`,
`photos.loading` ("Loading photo…"), the Maestro strings at `wifi-ap-photo.yaml:108-116`, the
Playwright selector `getByLabel('Latest photo from baby-001')` (`capture.spec.ts:96`), and the
`PreviewState` union itself (`PhotosScreen.tsx:28`). Renaming any of that would churn two E2E
suites for nothing.

So the internal names for the two levels of detail are **`thumb`** and **`full`**:

```ts
type PhotoTier = 'thumb' | 'full';
```

and the *wire* value stays what the contract says (`?size=preview`). The mapping lives in one
place, `photoUrl`. Do not leak `thumb` onto the wire, and do not rename the card.

### 4.1 `src/utils/photos.ts` — URL builder gains the level of detail

Extend the existing helper (currently `photos.ts:35-37`):

- `export type PhotoTier = 'thumb' | 'full';`
- `photoUrl(baseUrl: string, id: number, tier: PhotoTier = 'full'): string`
  - `'full'` → `` `${baseUrl}/photos/${id}` `` — **byte-identical to today**. No `?size=full`.
    This is the whole point of O-1's "absent means full": every cache entry, the Prism mock, the
    existing Playwright route and every pre-existing client keep working unchanged.
  - `'thumb'` → `` `${baseUrl}/photos/${id}?size=preview` ``.
- The default parameter keeps all existing call sites source-compatible, so this commit is
  green on its own.

`PHOTO_ID_PATTERN` and `parsePhotoToken` are untouched.

### 4.2 `src/constants/photos.ts` (new) — the two tunables

A new file rather than more entries in `constants/ble.ts`, which is about the BLE link and
already carries 15 timeouts.

- **`PHOTO_THUMB_TIMEOUT_MS = 8_000`** — ceiling on the thumb leg.

  **Yes, the timeout must differ per tier** (answering the review question directly). 20 s is
  correct for the full leg and wrong for the thumb leg, for two independent reasons. First,
  magnitude: the thumb is 6–14 KB, hard-capped at 32 KB by the device's `PREVIEW_MAX_BYTES`,
  against a 250–500 KB full photo
  (`wifi-ap-photo.yaml:66-74`), and BLE/Wi-Fi coexistence starvation no longer applies — the
  exclusive-energy-modes invariant tears BLE down while Wi-Fi is up
  (`services/http-retry.ts:1-8`). 8 s is already an order of magnitude over the expected time.
  Second, and decisive: **the two expiries mean different things.** Thumb expiry is *not* a
  user-visible error — it silently promotes to the full leg, which is exactly today's behaviour.
  A cheap failure should be declared early; there is no reason to sit on a broken thumb leg for
  20 s while the representation that actually matters waits behind it on a single-connection
  server. Full-leg expiry, when nothing is on screen, *is* the user-visible error, so it keeps
  the conservative bound.

  8 s is provisional on `esp32_spec.md`: if the measured on-device *encode* time for the reduced
  level exceeds ~2 s, raise this to `encode + 6 s` and record why. Log an `issue:` line in
  `negotiation.log` if that happens during implementation.

  **Link-budget context (round 2).** The requester is benching `GET /perftest?bytes=262144` first,
  because the link may be ~1 Mbit/s. If it is, the arithmetic *strengthens* this feature rather
  than undermining it, and by more than `@ui` first estimated. At the ~0.9 Mbit/s `esp32_spec.md`
  §1 measures for SoftAP, a ~10 KB preview is **~90 ms** on the wire against **~2.2–4.4 s** for a
  250–500 KB full photo. The two-tier split is therefore the dominant lever, not a marginal one,
  and 8 s keeps a large margin even including the device's own `HTTP_PREVIEW_WAIT_TIMEOUT_MS`
  (1500 ms) bounded wait for an in-progress preview. Two
  consequences for this plan if the bench confirms a slow link: the `thumbLoading` badge and the
  `thumbOnly` state become **long-lived rather than transient**, which raises the importance of
  never blocking on the full leg (§4.5 step 6) and of the badge being unobtrusive (§4.4); and
  `PHOTO_PREVIEW_TIMEOUT_MS` (20 s) should be re-checked against the measured full-photo time
  before implementation, since it is the one bound that could start expiring legitimately.

- **`PHOTO_PREVIEW_TIMEOUT_MS`** stays at `20_000` and stays where it is
  (`src/utils/photos.ts:11`). It now bounds the **full** leg only. Not renamed: its doc comment
  already ties it to the last rung of `HTTP_TIMEOUTS_MS` (`http-retry.ts:8`), it is imported by
  the screen and by tests, and "preview" here means the card, per §4.0.

- **`PHOTO_CACHE_MAX_ENTRIES = 20`** and **`PHOTO_CACHE_MAX_AGE_MS = 7 * 24 * 3600 * 1000`** —
  see §4.3.
*(A `PHOTO_SIZE_HINT_BYTES` constant stood here in round 2 and is removed — see §4.3a. The
device makes it unnecessary, and it was capable of misfiring.)*

  On `feature.md` §5's "adjustable without a code change": **taking a position, this is not worth
  honouring literally.** The two candidate mechanisms are a settings-screen control (out of the
  feature's scope, and a cache size is not a thing a parent of a baby monitor should be asked
  about) or `app.json` `extra` read through `expo-constants` (already a dependency, used at
  `SettingsScreen.tsx:4,50`). The latter *looks* like config but `app.json` is baked at build
  time, so changing it still requires a rebuild on native — it buys nothing over a named constant
  while adding indirection and an `undefined` branch to test. One exported constant with a doc
  comment is the honest answer; record it as a §5 position for `@main`.

### 4.3 `src/utils/photo-cache.ts` + `photo-cache.web.ts` (new) — the thumb disk cache

**Platform variants, not a `Platform.OS` branch.** Justification, because the tree contains both
idioms and picking the wrong one is a real cost:

- `services/ble.ts` branches on `Platform.OS === 'web'` *internally* — correct there, because
  both arms need the same surrounding bookkeeping and no import is platform-exclusive.
- `utils/export-logs.tsx` / `export-logs.web.tsx` are platform variants — correct there, and the
  identical reason applies here: **the native arm's imports must not exist in the web bundle.**
  `Paths.cache` is a *getter* that `console.warn`s on access
  (`ExpoFileSystem.web.ts:76-79`), so a module-level `new Directory(Paths.cache, 'photo-thumbs')`
  in a shared file would warn on every web page load, and `new File(...)` warns from its
  constructor (`:1-5`). A runtime branch cannot prevent that; only Metro's suffix resolution can.
- jscpd exempts `**/*.web.{ts,tsx}` (`.jscpd.json:9`), and there is almost nothing to duplicate
  anyway — the web half is ~10 lines of "there is no cache here".

**No `.web.tsx` variant of `PhotosScreen`.** The screen's logic is byte-identical on both
platforms; only "can I get a `file://` URI for the thumb" differs, and that is one `await` behind
this module's interface. Duplicating a 460-line screen to vary one function would be the worst
possible trade.

Interface (both files export exactly this — `tsc --noEmit` keeps them in step):

```ts
export type CachedThumb = { uri: string } | null;
export function getCachedThumb(deviceId: string, photoId: number): CachedThumb;
export type PhotoSizeLevel = 'preview' | 'full' | 'unknown';  // see §4.3a
export type CachedThumbResult = { uri: string; size: PhotoSizeLevel } | null;
export function cacheThumb(deviceId: string, photoId: number, url: string,
                           signal: AbortSignal): Promise<CachedThumbResult>;
/** Drop every cached thumb for one device — the epoch-reset path. */
export function purgeDeviceThumbs(deviceId: string): void;
```

`photo-cache.web.ts`: `getCachedThumb` returns `null`, `cacheThumb` returns
`Promise.resolve(null)`, `purgeDeviceThumbs` is a no-op. That is the whole file. See §4.7 for
what web does instead.

`photo-cache.ts` (native):

- **Directory**: `new Directory(Paths.cache, 'photo-thumbs')`, created lazily with
  `dir.create({ idempotent: true })` on first write. `Paths.cache` is explicitly documented as
  reclaimable by the OS (`Paths.d.ts:5-8`) — that is the right location (a thumb is disposable)
  and it means **every read must tolerate the directory having vanished**.
- **Key**: `${sanitize(deviceId)}-${photoId}.jpg`, where `sanitize` replaces every character
  outside `[A-Za-z0-9_-]` with `_`. Device ids are BLE identifiers — a colon-separated MAC on
  Android — and a `:` is not portable in a filename. Keying by device is mandatory: the photo
  counter is per-device, so two paired devices both have a photo `42`
  (`stores/photos-store.ts:6` is already `Record<deviceId, id>` for the same reason).
- **No ETag in the key, and no `If-None-Match`.** The design brief proposed keying on
  "photo id + response `ETag`". That is self-defeating: learning the ETag requires a round trip,
  which is the exact cost the cache exists to remove, and a cache you must revalidate to trust is
  not a cache. Within one device lifetime it is also unnecessary — the identifier is
  NORMATIVE-ly per-photo, never reused and never overwritten
  (`remote-photo/feature.md:93-97`), so `(deviceId, photoId, thumb)` **content-addresses** the
  bytes. (Independently: `downloadFileAsync` rejects on any non-2xx status, `File.d.ts:33-35` —
  so a `304` would arrive as an `UnableToDownload` error. Sending `If-None-Match` on this path
  would be an outright bug.)
- **Epoch invalidation — the one thing ETag keying would have caught, solved more cheaply.**
  `@esp32` is right that ids are unique per *(device, NVS epoch, SD card)*, not absolutely: erase
  NVS or swap the card and the counter restarts, so `/photos/0` becomes a different picture and a
  naive `(deviceId, photoId)` cache serves the old one forever. Fixing that with an ETag would
  reintroduce the round trip. Fix it instead with state the app already keeps: **the counter is
  monotonic within an epoch, so a non-monotonic id is the reset signal.** Whenever a new id
  arrives — `PHOTO:<id>` in the session hook or `postCapture`'s `outcome.id`
  (`PhotosScreen.tsx:237-238`) — compare it against `selectLatestPhotoId(state, deviceId)`
  (`stores/photos-store.ts:27-32`). If the new id is **≤** the stored one, the namespace has
  restarted: purge every cached thumb for that device before writing the new one. Zero contract
  change, zero extra request, and it detects the exact case `@esp32` raised.
  Backstop for the case monotonicity cannot see (a wipe followed by *fewer* photos than before,
  where the counter never revisits a cached id): entries older than **7 days** are dropped by
  `prune()`. Combined with the 20-entry ceiling, a stale thumb is bounded in both count and time,
  and the screen's worst case is one wrong thumb for a fraction of a second before the full photo
  — which is fetched fresh over HTTP every time — replaces it.
- **Write path** — `cacheThumb`:
  1. `const part = new File(dir, `${key}.part`)`, `const dest = new File(dir, key)`.
  2. Transfer into `part` — `expo/fetch` streamed into `part.writableStream()`, per §4.3a. One
     chunk in flight at a time; the response is **never buffered**. `X-Photo-Size` is read from
     the same response and returned to the caller alongside the URI.
  3. `part.move(dest)` — atomic rename. This is not optional: the type doc warns that on Android
     "if the download fails after it starts, a partially written file may remain at the
     destination" (`File.d.ts:20-24`). Downloading straight to `dest` would leave a truncated
     JPEG that a later `getCachedThumb` would happily serve, producing a permanently corrupt
     preview for that photo. Download-to-`.part`-then-rename makes a hit mean "complete".
  4. `void prune()` — fire and forget, **after** the write, never on mount. Directory IO on
     mount would delay the first paint, which is the one thing this feature exists to protect.
  5. Return `{ uri: dest.uri }`.
- **Read path** — `getCachedThumb`: `const f = new File(dir, key); return f.exists && f.size > 0
  ? { uri: f.uri } : null;` Synchronous (`exists` and `size` are sync properties,
  `NativeFileSystem.types.d.ts:169-172`), so the screen can consult it during render without an
  extra state round trip.
- **Eviction**: bounded by **count**, not bytes — thumbs are near-constant size, and a count is
  the direct answer to `feature.md` §5's "how many … in the app". `prune()` calls
  `dir.list()` (`Directory.d.ts:32-36`), sorts by `lastModified` descending
  (`NativeFileSystem.types.d.ts:~150`, the non-deprecated property — do **not** use
  `modificationTime`), and deletes everything past `PHOTO_CACHE_MAX_ENTRIES` (20 ≈ 500 KB at
  ~10 KB each, hard-capped at 32 KB), everything older than `PHOTO_CACHE_MAX_AGE_MS` (7 days),
  and any stale `.part` file older than a minute.
- **Failure contract — the one rule that must not be broken**: *every* function in this module
  is wrapped so that it can only ever return a value or `null`. It throws nothing, and it never
  surfaces anything to the user. A directory that cannot be created, a download that fails, a
  rename that fails, an OS cache wipe mid-read, a full disk — all of them log via `console.warn`
  and return `null`, and the screen then renders the **network** thumb URL directly in the
  `<Image>` (§4.4). The degraded path is not a special case: it is the same code path web always
  takes, so it is exercised by the entire web E2E suite on every run.

### 4.3a Reading `X-Photo-Size`: a conflict between two directives, and how it is resolved

`@main`'s directive says two things that cannot both be done with one mechanism:

> "Use `FileSystem.downloadFileAsync(url, tempPath)` to stream preview bytes directly to a
> `.part` file at the native layer"

> "Include a response header `X-Photo-Size: preview` (or `full`) … the client reads
> `X-Photo-Size: full` on the first response, immediately suppressing the second full-res fetch"

**`downloadFileAsync` does not expose response headers.** Verified in the installed package:
it returns `Promise<File>` and nothing else (`build/File.d.ts:19-40`), and the only
response-derived value anywhere on the download path is `DownloadProgress.totalBytes`, taken from
`Content-Length` (`build/NetworkTasks.types.d.ts:1-12`). `File.createDownloadTask` is the same —
`DownloadTaskOptions` carries *request* headers, never response ones (`:136-166`). The `<Image>`
path exposes nothing at all. So a preview leg built on `downloadFileAsync` is structurally unable
to honour O-4, and the double-download O-4 exists to prevent would still happen.

(Two smaller corrections to the same directive, for whoever writes the code: the classic
`FileSystem.*` namespace no longer exists in SDK 57 — it is the static `File.downloadFileAsync` —
and the destination must be a `File`/`Directory` instance, not a path string.)

**Resolution: `expo/fetch` streamed into `File.writableStream()`.** This satisfies both directives
at once and needs no new dependency (`expo/fetch` ships inside the `expo` package, already at
`~57.0.2`):

```ts
import { fetch } from 'expo/fetch';
const res  = await fetch(url, { signal });          // headers readable
const tier = res.headers.get('X-Photo-Size');        // 'preview' | 'full' | null
await res.body.pipeTo(part.writableStream());        // streamed, never buffered
part.move(dest);
```

- **The zero-JS-heap requirement is still met.** `pipeTo` moves one chunk at a time between two
  native-backed streams; peak JS residency is a single chunk, not the response. This is a
  *streaming* path, not the `fetch`-then-buffer path §1 rejected — the distinction that matters
  is buffering, not whether a JS object is involved. `expo/fetch`'s body is a real WHATWG
  `ReadableStream` (`resp.body.getReader()` is the documented SDK 56/57 usage) and
  `File.writableStream(): WritableStream<Uint8Array>` is on the installed `File`
  (`build/File.d.ts:~102`).
- **`tier === 'full'`** → skip the full leg entirely, mark the layer as full-resolution, and
  reveal it directly. One stream instead of two, which is exactly O-4's intent.
- **Header absent → treat as `full`. No size heuristic.** Round 2 of this spec proposed a
  `Content-Length` threshold as a fallback; the sibling re-read killed it, correctly.
  `esp32_spec.md` emits `X-Photo-Size` on **both levels**, on **200 and 304**, and states that its
  absence means firmware predating this feature — which ignores `?size=preview` and therefore
  returns the full photo. So absence is not ambiguous, it is *informative*, and "absent ⇒ full" is
  exact where a threshold is only probable. The threshold was also capable of the specific harm
  O-4 exists to prevent: a dark, high-compression full photo under old firmware can fall below
  40 KB, be misread as a preview, and trigger the second fetch. Deleted.
- **Three states, not two — because "absent" means different things on different paths.** The
  returned level is `'preview' | 'full' | 'unknown'`:
  - `'preview'` / `'full'` — the header was read. Absent-but-readable resolves to `'full'` per the
    bullet above.
  - `'unknown'` — **headers were not readable at all**, which happens only on the header-blind
    fallback path below. `'unknown'` must **not** collapse to `'full'`: doing so would suppress
    the full leg on every single request and the app would never show anything but a preview.
    `'unknown'` therefore proceeds to the full leg — today's behaviour, always safe, at worst one
    redundant fetch against old firmware.
  This distinction is the only reason the type is not a boolean, and it is worth the extra member:
  conflating "the server said nothing" with "we could not listen" turns a graceful degradation
  into a permanently low-resolution app.
- **Fallback if `pipeTo` proves unworkable on this RN version.** The two streams come from
  different Expo packages and the pipe is the one part of this plan not verifiable by reading
  type declarations. If it fails at implementation time, revert the preview leg to
  `File.downloadFileAsync`, return `'unknown'` for the level, and **log an `issue:` line in
  `negotiation.log`** so `@main` knows O-4's optimisation is inactive on native rather than
  quietly absent. Do not silently degrade, and do not substitute a size heuristic.

Everything else in §4.3 — the `.part`-then-`move` atomicity, the key, the monotonicity purge, the
count/age bounds, the never-throws contract — is unchanged; only the transfer call differs.


### 4.4 `src/screens/PhotosScreen.tsx` — the two-tier card

**Sequential, not parallel.** The thumb is requested first; the full `<Image>` is mounted only
once the thumb has resolved (loaded *or* failed). Rationale: the device runs
`WebServer::handleClient` on the loopTask (`esp32-s3/lib/HttpServer/HttpServer.h:55`) — one
connection at a time. Firing both at once does not overlap anything; it either queues or gets the
second connection dropped, and it puts the 250–500 KB stream in front of the ~10 KB one on a
server that cannot interleave them. `esp32_spec.md` strengthens this: the preview handler's
bounded wait for an in-progress preview (`HTTP_PREVIEW_WAIT_TIMEOUT_MS`, 1500 ms) runs *inside*
`WebServer::handleClient()` on loopTask and **stalls every other TCP request for its duration**.
A parallel full-res request would sit behind that stall by construction. Sequential costs the
full photo about +90 ms of link time and buys the entire point of the feature.

**State model.** Keep one atom so no handler ever needs to read current state:

```ts
type TierStatus = 'idle' | 'loading' | 'ok' | 'failed';
const [tiers, setTiers] = useState<{ key: string; thumb: TierStatus; full: TierStatus }>(...)
```

`key` is the existing `imageKey` shape extended with the device: `${deviceId}-${latestId}-${nonce}`.
A status write for a stale `key` is discarded, exactly as `previewStatus.key` does today
(`PhotosScreen.tsx:193-194`). All writes go through **functional updaters**
(`setTiers(prev => …)`), so no handler closes over state.

`PreviewState` (`PhotosScreen.tsx:28`) grows from 6 members to 7:

```ts
type PreviewState =
  | 'empty' | 'waitingForWifi' | 'rejoining'
  | 'loading'        // nothing decodable yet
  | 'thumbLoading'   // thumb on screen, full leg in flight  → corner badge
  | 'thumbOnly'      // thumb on screen, full leg failed      → no badge, retry affordance
  | 'photo'          // full photo on screen
  | 'error';         // both legs failed, nothing to show
```

Resolution order in the IIFE at `:197-217` is unchanged for the first three members
(`empty` → `rejoining` → `waitingForWifi` stay exactly as they are, so the Maestro flow's
opening `notVisible: 'Waiting for the Wi-Fi connection…'` wait at `wifi-ap-photo.yaml:60-63`
keeps its meaning). Then: `full === 'ok'` → `photo`; `thumb === 'ok' && full === 'failed'` →
`thumbOnly`; `thumb === 'ok'` → `thumbLoading`; both failed → `error`; otherwise `loading`.

**The error rule, which is AC 6**: `'error'` is reachable **only** when nothing is on screen.
`full === 'failed'` while `thumb === 'ok'` resolves to `thumbOnly` and the picture stays. This is
also why the existing `previewReachable` tolerance for `wifiState === 'error'`
(`PhotosScreen.tsx:49-60`) must be left exactly as it is — unmounting on a `/health` blip throws
away bytes, and now it would throw away a *visible* photo.

**Render.** Inside the existing `previewCard`, a single relatively-positioned box holds both
images, absolutely filling it:

```
<View style={styles.imageStack}>            // flex:1, alignSelf:'stretch', position:'relative'
  {thumbUri  && <Image key={`${key}-t`} … style={[styles.image, styles.stacked]} />}
  {fullUri   && <Image key={`${key}-f`} … style={[styles.image, styles.stacked,
                                                  { opacity: fullOpacity }]} />}   // Animated
</View>
```

- `styles.stacked = StyleSheet.absoluteFillObject`; the top layer's opacity is an
  `Animated.Value` starting at 0 (§"Reveal style" below), so the full-res element is an
  `Animated.Image`. **`opacity` only, no `position: 'absolute'` toggle.** Today's `imageHidden`
  (`PhotosScreen.tsx:459`) flips `position` too, which changes layout participation and is a
  flicker source when two elements are stacked. With both children already absolute, opacity is
  the only thing that changes.
- `styles.imageHidden` is **deleted**. That is O-3's proposal made concrete: nothing is ever
  hidden because it is loading; things are hidden only because something better is on top.
- **The thumb is never unmounted.** It stays under the full photo for the life of the photo id.
  Unmounting it at the swap is the classic blank-frame bug (on Android it releases the Fresco
  bitmap; on web it drops the background-image) and it saves one decoded thumb bitmap
  (~300 KB at 320×240 RGBA) that is not worth a flash. This is the display-side counterpart of
  the reasoning already in the tree at `PhotosScreen.tsx:49-60`: bytes that have arrived are
  never thrown away, and now that includes pixels that are already on screen.
- **Layering, not source-swapping.** Do **not** mutate one `<Image>`'s `source` from `file://`
  to `http://`. On Android that hands Fresco a new request on a live view and can flash blank
  while it re-initialises; on web it changes `uri`, which is the first entry in RNW's load-effect
  dep list (`Image/index.js:262`) and therefore aborts and restarts. Two elements, two stable
  sources, one animated opacity.

**Reveal style: a short cross-fade — changed in round 2, and the reason matters.**

Round 1 ruled an instant flip. That ruling was contingent on O-6 being unresolved, and O-6 is now
resolved the other way: both layers come from the **same captured frame**, same instant, same
exposure, same colour balance. The condition the ruling rested on is gone, so the ruling changes.
`@ui` also over-argued a second point in round 1 — "blending a soft image with a sharp one at 50 %
is visibly softer than either" — which is wrong **in this specific configuration**, and that is
the decisive technical fact:

> The bottom layer stays mounted at **full** opacity for the whole transition (§4.4). The top
> layer is composited *over* it at rising alpha. So the on-screen result is never a 50/50 average
> of soft and sharp — it is the sharp image painted over a fully opaque soft image of the
> identical scene, in perfect registration. There is no contrast dip, no luminance dip, and no
> intermediate state that is worse than the starting one. The composite improves monotonically
> from soft to sharp.

That is exactly the picture "quietly replaces it" (`feature.md` §1) describes, and it is what a
hard cut cannot give: the swap lands at an unpredictable moment, one to several seconds after the
preview, and a discontinuity at an unpredictable moment is more attention-grabbing than a smooth
one. Drawing the user's eye to a transition they do not need to notice is the wrong outcome for a
baby monitor.

Specification:

- **Driver: `Animated` from `react-native` core.** Not `react-native-reanimated` — it is installed
  at 4.5.0 but `ui/AGENTS.md` still lists it under "Removed", and this spec will not resolve that
  contradiction as a side effect of a transition. Core `Animated` is unambiguous and sufficient
  for one opacity value.
- **180 ms, `Easing.out(Easing.quad)`, no delay.** Long enough to read as continuous, short enough
  that it never delays perceived completion.
- `useNativeDriver: Platform.OS !== 'web'` — opacity is native-drivable on Android; on web the
  native driver is unsupported and warns.
- **Only the top layer animates.** The bottom layer's opacity is never touched. If a future change
  animates both, the contrast dip this section rules out comes straight back.
- **The `Animated.Value` lives in a ref and is reset to 0 whenever `tiers.key` changes**, in the
  same effect that mounts the layer. Cancel any in-flight animation on unmount and on key change;
  never restart it on a plain re-render.
- **Reduced motion**: honour `AccessibilityInfo.isReduceMotionEnabled()` — when set, jump straight
  to opacity 1 with no animation. A cross-fade is a non-essential motion effect and must be
  skippable.
- **This does not reintroduce the §4.6 trap.** `style` is not in react-native-web's load-effect
  dependency list (`Image/index.js:262`), and an `Animated.Value` changes no handler identity, so
  animating opacity cannot abort an in-flight download. Verified, not assumed.
- **Fallback**: if the animation proves troublesome on either platform, reverting to a boolean
  opacity flip is a one-line change and remains behaviourally correct. Take it rather than
  shipping a janky fade, and note it in `negotiation.log`.

*Had O-6 gone the other way* — a second sensor grab — the cross-fade would have been actively
harmful: two moments superimposed at intermediate opacities ghost a moving subject and sweep an
exposure difference across the frame. Recorded so that if the firmware ever falls back to a
separate exposure, this section is known to depend on it and must revert to the hard flip.

**Why the swap has no flash, no blank frame, and no layout jump:**

1. The full `<Image>` is mounted at `opacity: 0` and only flipped to `1` **inside `onLoad`**. By
   the time `onLoad` fires the pixels are already there: on Android Fresco has attached the
   decoded bitmap; on web `ImageLoader.load`'s callback runs after `image.decode()` resolves
   (`ImageLoader/index.js:104-114`) and RNW has had `backgroundImage` set to that URL since its
   first render (`Image/index.js:180-190`). The flip is a pure compositor change on a resource
   that is already decoded — there is no frame in which neither image is painted.
2. **No layout jump** because the card's geometry is content-independent:
   `previewCard` is `minHeight: 220` + `aspectRatio: 4/3` + `overflow: 'hidden'`
   (`PhotosScreen.tsx:439-445`), and both children are `absoluteFill` inside it. The card cannot
   resize, and neither child can push the other. The *only* residual jump risk is the two tiers
   having different aspect ratios under `resizeMode="contain"`. O-5 is resolved (§3): the
   downscale preserves the sensor aspect ratio, with no cropping and no anamorphic stretching, so
   both layers letterbox identically and the swap is geometrically neutral by contract rather
   than by luck.
3. **Opacity is safe to drive from state; handlers are not.** See §4.6 — `style` is not in RNW's
   load-effect dependency list, so re-rendering the opacity cannot restart a download.

**The loading indicator.** Replace the centred `ActivityIndicator` + "Loading photo…" for the
`thumbLoading` state with a small corner badge: an `ActivityIndicator size="small"` positioned
absolutely in the card, with `accessibilityLabel={translate('photos.loadingFull')}` — a **new**
string, deliberately **not** `photos.loading`. The centred spinner + `photos.loading` copy is
kept unchanged for the `loading` state (nothing on screen). This matters for E2E: Maestro's
`extendedWaitUntil: notVisible: 'Loading photo…'` (`wifi-ap-photo.yaml:117-119`) then resolves as
soon as the **thumb** lands, which is the acceleration this feature is for, and the new string
gives §6 something to assert for the full leg. Do not reuse the old copy for the badge, or the
Maestro wait silently starts measuring the full leg again.

**Retry.** `onRetryPreview` (`:268-270`) keeps bumping `imageNonce`, which now invalidates
`tiers.key` and restarts **both** legs. Additionally, when `previewState === 'thumbOnly'` the
retry affordance is rendered *beside* the picture (not replacing it) so the user can re-ask for
the full photo without losing what they can see.

**Capture flow, `postCapture`, BLE subscription, SoftAP fallback: unchanged.** This feature
touches display only. `onCapture` (`:219-266`) is not modified.

### 4.4a Getting as close to "first frame" as the platforms allow

AC 7's intent (§2 O-7) is honoured by three concrete mechanisms, in the order they matter:

1. **`styles.imageHidden` is deleted** (§1 Finding B). This is the big one and it is pure
   subtraction: today a photo the browser already has is deliberately hidden behind a spinner for
   the whole of `previewState === 'loading'`.
2. **Seed `ImageUriCache` with `Image.prefetch(thumbUri)` once, immediately after the thumb's
   first successful `onLoad`.** `ImageLoader.prefetch` is the *only* thing that calls
   `ImageUriCache.add` (`ImageLoader/index.js:123-131`), and `add`-then-`remove` leaves the entry
   present with `refCount: 0` — `remove` only decrements, and `_cleanUpIfNeeded` evicts solely
   when the 256-entry ceiling is crossed (`:29-56`). So the entry survives for the page session.
   On every later mount of that URI, `ImageLoader.has` is true, the component initialises to
   `LOADED` rather than `IDLE` (`Image/index.js:161-169`), `shouldDisplaySource` is true on the
   **first** render, and `backgroundImage` is applied before the first paint. That is literal
   first-frame display on web for any photo seen earlier in the session — the AC 5 journey. It
   costs one no-op call and no network (the bytes are in the browser cache).
   On native the same call warms Fresco, which is worth having but does not make decode
   synchronous.
3. **The card never regresses to a spinner once anything is showing** — guaranteed structurally by
   the `PreviewState` resolution order in §4.4, where `'error'` is unreachable while a layer is up.

What none of this buys is a synchronous first paint on a *cold* mount — app just launched, thumb
on disk, nothing in any in-memory cache. Web needs its second render; Android needs Fresco's
decode. Both are sub-frame-to-a-few-frames and neither shows a spinner, because the spinner is
gated on `previewState === 'loading'` and the disk hit resolves before a human perceives it. That
is the gap §2 O-7 asks to be worded around, not a defect to engineer away.

**The assertable form, for `@e2e-web` and the jest suite:** `photos.loading` never becomes
visible. Do not assert a frame count, and do not assert on `requestAnimationFrame` ordering.

### 4.4b `LOAD_FULL_PHOTO` — the full-resolution leg's default

Everything specified in §4.4, §4.4a, §4.5 and §4.6 about the full-resolution layer is
**implemented, shipped and tested**. What follows is its *default*, not a reduction in scope:
the capability is in the binary and enabling it is a one-line flip, not a piece of work.

```ts
// src/constants/photos.ts
export const LOAD_FULL_PHOTO: boolean = false;
```

- **Why off.** The link is the bottleneck — `esp32_spec.md` §1 measures ~0.9 Mbit/s over the
  device hotspot, where the preview is ~10 KB against 250-500 KB for the full photo. The archive
  is untouched: the device still captures and stores the full photo exactly as before, and still
  serves it. The app simply does not pull it over the link.
- **The `: boolean` annotation is load-bearing and must not be removed.** Inferred as the literal
  `false`, TypeScript narrows `fullUri` to `null`, every `fullUri !== null` comparison becomes
  provably false, and `tsc` fails with **TS2367** on code that is correct and deliberately
  reachable. This is not hypothetical — the same failure shape appeared during the hotspot merge
  when a `previewState !== 'rejoining'` comparison outlived its union member.
- **Single point of effect.** The flag gates `fullUri` and nothing else. Everything downstream —
  `showFullLayer`, the layering, the cross-fade, the badge, the retry affordance, the state
  machine — reads `fullLegRuns = fullUri !== null`, so flipping the default cannot leave a
  half-enabled path behind.

**The state-machine consequence, which is the part that bites.** With the leg off, the second
request never happens, so `resolved.full` stays `'idle'` **forever**. Two branches must therefore
key off "is a second leg coming?" rather than off `full`'s value:

| Thumb | Naive branch | Result | Correct branch |
| --- | --- | --- | --- |
| `'ok'` | `full === 'failed' ? 'thumbOnly' : 'thumbLoading'` | stranded under a permanent badge | `!fullLegRuns → 'photo'` |
| `'failed'` | `thumb === 'failed' && full === 'failed'` | spinner forever, never reaches `'error'` | `thumb === 'failed' && (!fullLegRuns || full === 'failed')` |

`fullLegRuns` is deliberately the same predicate that already covered the device substituting the
full photo for a preview request (`X-Photo-Size: full`): both mean *what is on screen is all that
is coming*, and folding them into one condition is why the flag needed no new state.

**Consequence worth stating plainly:** with the leg off the preview is the *only* source, so a
preview failure is a hard, user-visible failure with a Retry — where previously the full leg was
an implicit safety net. That is honest and recoverable, and it is contract-compatible because the
device substitutes rather than fails (`feature.md` §2 *Behavior*); but it is a real behavioural
difference from the flag-on path and is asserted as such in §6.

**`photos.loadingFull` and `photos.retryFullPhoto` stay.** They are live strings on the flag-on
path, reachable code, and referenced from the JSX regardless of the default — `knip:files` and
`tsc` both stay green, verified.


### 4.5 The thumb leg, precisely

Driven by one effect keyed on `[deviceId, latestId, imageNonce, previewReachable]` — the same
inputs as `tiers.key`, and deliberately **not** `device` (see the comment at
`PhotosScreen.tsx:102-109`: `updateDevice` rebuilds the object on every patch, and an effect
keyed on it was a real, debugged bug that left the screen permanently spinning).

1. Synchronously consult `getCachedThumb(deviceId, latestId)`. On a hit, set `thumbUri` to the
   `file://` URI and skip to step 4. **Zero network.** This is AC 5.
2. On a miss, arm an `AbortController` with `setTimeout(PHOTO_THUMB_TIMEOUT_MS)` and call
   `cacheThumb(deviceId, latestId, photoUrl(base, latestId, 'thumb'), signal)`.
3. If it resolves non-`null`, use the `file://` URI and keep its `tier`. If it resolves `null`
   (web, or any native failure), fall back to `thumbUri = photoUrl(base, latestId, 'thumb')` —
   the network URL straight into the `<Image>`, header-less, exactly the shape the current code
   uses. Same rendering path either way; only persistence and tier knowledge differ.
4. Mount the thumb `<Image>`. Its `onLoad` → `thumb: 'ok'`; its `onError` → `thumb: 'failed'`.
   On the web/degraded path only, arm the `PHOTO_THUMB_TIMEOUT_MS` timer against
   `onLoadStart` too, since there is no download promise to bound.
5. **If `tier === 'full'` (O-4), stop here.** The bytes already on screen *are* the full photo —
   an old-firmware fallback or a device that could not produce a preview. Set `full: 'ok'`
   without mounting a second `<Image>` and without issuing a second request. This is the whole
   point of `X-Photo-Size`: one stream where a naive implementation would take two, on a server
   that can only serve one at a time. On web, where no header is readable, this optimisation is
   simply unavailable and the second request happens — acceptable, because the affected case is
   already the degraded one.
6. Otherwise, on `thumb` reaching `'ok'` **or** `'failed'`, set `full: 'loading'` and mount the
   full `<Image>` with `photoUrl(base, latestId)` — the un-parameterised URL, byte-identical to
   today's. Its `onLoadStart` arms `PHOTO_PREVIEW_TIMEOUT_MS`, `onLoad` clears it and sets
   `full: 'ok'`, `onError`/expiry sets `full: 'failed'`.
7. Cleanup aborts the controller and clears both timers.

A thumb failure never produces user-visible text — it is a `console.warn` and a promotion.

### 4.6 The identity-stable-handler trap, doubled

`PhotosScreen.tsx:159-165` documents the hazard. It is real and it is worse here, so state the
mechanism exactly rather than restating the warning.

**Mechanism, verified in the installed version.** RNW's load effect is
`React.useEffect(…, [uri, requestRef, updateState, onError, onLoad, onLoadEnd, onLoadStart])`
(`node_modules/react-native-web/dist/exports/Image/index.js:262`). Its body begins with
`abortPendingRequest()` and its cleanup is `abortPendingRequest` (`:227,254-261`), which calls
`ImageLoader.abort` and detaches the in-flight `Image()` (`ImageLoader/index.js:62-69`).
**Any** new identity for **any** of those four callbacks therefore cancels the in-flight download
and starts it over from byte zero.

**The one line that must never be written.** The obvious way to express the reveal is

```tsx
<Image source={{ uri: fullResHttpUrl }}
       style={[styles.fullSize, { opacity: fullLoaded ? 1 : 0 }]}
       onLoad={() => setFullLoaded(true)} />   // ← BUG. Do not ship this.
```

That inline arrow is a **new function identity on every render**. `onLoad` is in RNW's load-effect
dep list, so the effect re-runs, `abortPendingRequest()` cancels the in-flight download, and it
restarts from byte zero. Worse, it self-perpetuates exactly as the comment at
`PhotosScreen.tsx:159-165` records for the single-image case: load starts → `onLoad` fires →
`setFullLoaded` → re-render → new identity → abort → load starts again. The full photo may never
finish on a slow link, and there is **no error, no warning and no failing test** — it simply gets
slower. Every handler on both layers goes through `useCallback` with the dep list in rule 1 below.
The style array may stay inline; only the four callbacks matter.

Two `<Image>` elements means six handlers. The specific way a two-tier design breaks is not
subtle once named: *a full-leg handler whose `useCallback` deps include anything the thumb leg
writes.* When the thumb finishes, that dep changes, the full leg's handlers get new identities,
and its half-downloaded 250–500 KB stream is thrown away and restarted — on a single-connection
server. The feature would ship measurably **slower** than what it replaces, with no error
anywhere.

Five rules, all mechanical and all checkable:

1. **Each tier owns its own `useCallback` set, and the dep array is exactly `[tierKey,
   clearTimer]`** where `tierKey = `${tiers.key}-t`` / `` `${tiers.key}-f` ``. `tierKey` is
   derived only from `(deviceId, latestId, imageNonce)` — the same inputs that determine that
   tier's `uri`. When `tierKey` changes, `uri` changes too, so the effect *must* re-run and the
   abort is correct.
2. **No handler may depend on `tiers`, `previewState`, the other tier's status, or `device`.**
   Enforced by construction: every write is a functional updater
   (`setTiers(prev => prev.key === k ? {…prev, full: 'ok'} : prev)`), so no handler needs to read
   state.
3. **Stale-key guard inside the updater, not in the deps.** The `prev.key === k` comparison lives
   in the updater body where it costs no identity.
4. **`key` props must not encode status.** `` `${tiers.key}-t` `` / `` `${tiers.key}-f` `` only.
   A `key` containing `tiers.full` would remount the element on every transition, which is the
   same bug wearing a different hat.
5. **Style may depend on state freely.** `style` is not in the effect's dep list (`:262`), so the
   opacity animation in §4.4 cannot restart anything. This is worth writing down because the obvious
   defensive instinct — memoise the style array too — is unnecessary, and the *un*obvious one —
   memoise the handlers "for perf" with a lazy dep list — is the actual bug.

Extend the existing comment block at `:159-165` rather than replacing it, and add the regression
test in §4.8. Cite the RNW line numbers in the comment so the next reader can re-verify against
whatever version is installed then.

### 4.7 Web: what it does instead, and the mixed-content question

**Web gets no disk cache, and needs none of the machinery.** `expo-file-system` on web is not
"limited" — it is a warn-only stub with no storage behind it
(`node_modules/expo-file-system/src/ExpoFileSystem.web.ts`, every method `console.warn`s;
`downloadFileAsync` resolves to `undefined`). `photo-cache.web.ts` therefore returns `null` from
both functions and web always takes the degraded path from §4.3, which is a first-class, fully
tested path rather than a fallback.

What web *does* get, all of it real:

- **The two-tier swap itself**, which is the bulk of the win: ~10 KB to first picture instead of
  250–500 KB.
- **Removing `imageHidden`** (§1 Finding B), which is worth more on web than anywhere else,
  because RNW sets `background-image` from the first loading render (`Image/index.js:180-190`) —
  so a browser-cached photo paints in the first frame instead of behind a spinner.
- **The browser HTTP cache**, which is the only persistence available. Today `Cache-Control:
  no-cache` reduces it to a `304` revalidation on every re-open — one RTT, ~100 bytes, no body.
  Visually that is close to instant and it is honest to say so; it is nonetheless a request to
  the device. O-2 resolved this to `private, max-age=300` on the preview level (§3), so within
  that window web re-open is genuinely zero-network for the preview and AC 5 holds on both
  platforms; the full level keeps `no-cache` and is refetched, which is what bounds staleness.
  See §4.10.

An in-memory `Map<string, blobUrl>` on web was considered and **rejected**: it would put the JPEG
bytes on the JS heap on the one platform where the disk cache is unavailable, require
`URL.revokeObjectURL` discipline against a component tree that unmounts on navigation, and
duplicate a cache the browser already maintains better. It also reintroduces exactly what
`remote-photo/ui_spec.md:400-407` warned about, for no gain.

**Mixed content** (`remote-photo/ui_spec.md:97-101`): an HTTPS-served web build cannot reach
`http://<device-ip>/photos/42`. The question is whether routing thumb bytes through a JS request
changes that.

- **On web: unchanged, and deliberately so** — because on web there is no JS request. The thumb
  goes through `<Image>` exactly like the full photo does today.
- Had we put a JS `fetch` on the web thumb path, it would have been **strictly worse**, and this
  is a substantive reason for the platform split rather than a convenience: an image load is
  *passive* mixed content (historically warned, now auto-upgraded, and in any case a separate
  browser policy), whereas `fetch()` is *active* mixed content — hard-blocked with no user
  override and no upgrade path. The design brief's "fetch the preview in JS" would therefore
  have converted a degraded-but-sometimes-working web path into a guaranteed-broken one.
- **On native: unchanged.** There is no mixed-content concept; the only gate is Android's
  cleartext policy, and `ui/plugins/with-local-http.js` installs a permissive `<base-config>`
  covering **every** host (deliberately — a DHCP-assigned device IP cannot be expressed as a
  `<domain>` entry, see the plugin's SCOPE comment). `downloadFileAsync` goes out over OkHttp
  under that same policy, so it is covered by construction. No plugin change, no new host to
  whitelist.

### 4.8 Positions on `feature.md` §5's open questions owned by `@ui`

- **"How many in the app": 20 thumbs, count-bounded, pruned after write.** ≈500 KB in a directory
  the OS may reclaim at will. Not user-configurable — see §4.2 for why `app.json extra` is
  indirection rather than configurability.
- **"Should time-to-first-picture be asserted by an automated test, and at which level?" —
  not in the app suite, and `@ui` should not own it.** Neither harness can measure it
  meaningfully: Playwright runs against Prism over loopback, where the number reflects Docker and
  not the device; Maestro has no timing assertion primitive and its own flow already records why
  it cannot poll fast enough to see the capture at all (`wifi-ap-photo.yaml:66-74`). What §6 can
  and does assert is **ordering and identity** — that the thumb URL is requested first, that a
  picture is on screen before the full request completes, and that the full photo replaces it.
  The wall-clock number belongs to the firmware E2E, which has serial timestamps
  (`[SAVED] /photos/photo_000022.jpg` at a known millisecond) and can bracket
  request-to-last-byte for both levels on real hardware. Routed to `@esp32` / `@e2e` in
  Suggestions.
- **Failure granularity stays as it is.** `photos.loadFailed` + Retry remains the single message,
  now reachable only when nothing is on screen. Neither `<Image>` nor `downloadFileAsync` exposes
  an HTTP status (`NetworkTasks.types.d.ts:1-12`), and every cause leads to the same user action.

### 4.9 Supporting edits

- **i18n** — `src/i18n/translations/en.ts` (`photos` block at `:229-251`) and `fr.ts`, mirrored in
  the `TranslationDictionary` type (`en.ts:444+`) so `tsc --noEmit` stays strict. Exactly one new
  key: `loadingFull` (en: `'Loading the full photo…'`). **No existing string is changed** —
  `photos.loading`, `photos.loadFailed`, `photos.previewLabel`, `photos.waitingForWifi` are all
  load-bearing for Maestro and Playwright selectors.
- **`accessibilityLabel`** — the thumb and full `<Image>` must **not** both carry
  `photos.previewLabel`, or `getByLabel('Latest photo from baby-001')` (`capture.spec.ts:96`)
  becomes a strict-mode violation with two matches. The **full** image keeps `previewLabel`
  unchanged; the thumb carries no label while the full one is mounted. Simplest correct rule:
  give the label to the topmost *visible* tier — `previewLabel` on the thumb while
  `full !== 'ok'`, moved to the full image once it is shown. One label at all times, existing
  selector unchanged, and the label always describes what the user is actually looking at.
- **`knip:files`** — `photo-cache.ts` must land in the same commit as its first importer, and
  `constants/photos.ts` likewise. Reflected in §5's ordering.
- **jest** — `expo-file-system` needs a mock; the package ships `mocks/FileSystem.ts`, but the
  suite runs under `testEnvironment: 'node'` with `react-native` wholly mocked
  (`jest.setup.ts:8-52`), so a local `jest.mock('expo-file-system', …)` exposing `File`,
  `Directory`, `Paths` is simpler and keeps `transformIgnorePatterns` untouched.

### 4.10 Client-side ruling on `Cache-Control` for `GET /photos/{id}`

Asked directly, so answered directly. **The header affects exactly one of the four paths.**

| Path | Cache actually used | Does `Cache-Control` matter? |
| --- | --- | --- |
| Preview, native | `photo-cache.ts` on disk (§4.3) | **No.** `downloadFileAsync` writes the bytes to a file; every later read is `file://` and never touches HTTP. The header is inert here. |
| Preview, web | Browser HTTP cache | **Yes — this is the only path it governs.** `photo-cache.web.ts` returns `null`, so the browser is the whole cache. `private, max-age=300` applies here and nowhere else. |
| Full-res, web | Browser HTTP cache | Yes, but this level is not what O-2 asks to change; `no-cache` may stand. |
| Full-res, Android | Fresco | **No.** Fresco's disk cache is a content cache keyed on the URI, not an HTTP cache; it does not consult `Cache-Control` at all. |

So the entire argument about this header is an argument about **the web build's preview path**,
and nothing else — a much narrower stake than it first appears.

**Resolved value: `private, max-age=300`** (O-2, §3) — five minutes, which is what `@ui`
originally asked for and what `@main` ruled after the conflict with `esp32_spec.md`'s 60 s.

Why not 60 s: it does not serve AC 5. A user switching to Settings and back is routinely more
than a minute later, so the preview would refetch on exactly the journey the criterion names.

Why not 86400: the stale-after-reset window is a **web-only, unpurgeable** exposure. Native
self-heals through §4.3's monotonicity purge; web has no app-managed cache and no eviction API
reachable from the page. The mitigation `@ui` offered for 24 h — that the `no-cache` full level
pops over the stale preview within a second or two — is real but is not a guarantee, because it
fails in precisely the `thumbOnly` state (full leg also failed), which is the one state where the
stale preview is what the user is left looking at. A bounded TTL is a stronger guarantee than a
mitigation that lapses in the bad case, and five minutes costs nothing that matters.

**Does an aggressive `immutable` make the app's invalidation story better or worse? Worse, and
asymmetrically so.** The app's own cache is invalidatable — §4.3 purges a device's thumbs the
moment a non-monotonic photo id proves the counter restarted, and prunes on age and count
regardless. A browser entry marked `immutable` for a year is not: there is no eviction API
reachable from the page, a reload does not drop it, and the app has no way to learn that it
should. `immutable` would therefore take the *one* platform with no app-managed cache and give it
the *most* durable stale entry, with recovery only through the user clearing site data. It also
breaks the natural pairing — the platform that can detect the epoch reset (native) is the one that
does not need the header, and the platform that needs the header (web) is the one that cannot act
on the detection.

`public` is separately wrong and `@ui` supports dropping it: the device is on a private LAN with
no origin isolation from anything else on that network, and `public` licenses shared and
intermediary caches to keep a household's photos.

**`Vary` is not needed** — provided O-1 is granted and the level of detail lives in the URL. If
O-1 were rejected in favour of a header-based selector, `Vary` would become mandatory *and*
insufficient, because Fresco ignores it entirely. That is one more reason O-1 is the load-bearing
objection of the six.

## 5. Commit Plan

Ordered, atomic, each one keeping `yarn run check` (`format:check` + `lint` + `typecheck` + `dup`
+ `knip:files`) and jest green. Ordering is forced by two gates: `tsc --noEmit` refuses a
translation key or type arm referenced before it exists, and `knip:files` fails on a file nothing
imports — so every new file ships with its first consumer.

1. **`feat(ui): add size param to photoUrl`** *(43)*
   `src/utils/photos.ts`, `src/utils/__tests__/photos.test.ts`. `PhotoTier` union, optional third
   parameter defaulting to `'full'` and emitting the current URL unchanged; `'thumb'` appends
   `?size=preview`. Existing call sites untouched by the default.

2. **`feat(ui): add photos i18n key for full load`** *(41)*
   `src/i18n/translations/en.ts`, `fr.ts`. One new `photos.loadingFull` key plus its
   `TranslationDictionary` entry. Pure data, must precede its consumer.

3. **`feat(ui): add thumb disk cache for previews`** *(43)*
   `src/constants/photos.ts` (new), `src/utils/photo-cache.ts` (new),
   `src/utils/photo-cache.web.ts` (new), `src/utils/__tests__/photo-cache.test.ts` (new).
   `expo/fetch` streamed into a `.part` file's `writableStream()` then `move` (§4.3a), with
   `X-Photo-Size` read off the same response and the `Content-Length` heuristic as its fallback;
   sync `exists`/`size` read; count- and age-bounded prune after write; `purgeDeviceThumbs`;
   never-throws contract; web stub returns `null`. The test file is the first importer, so
   `knip:files` stays green.

4. **`feat(ui): default the full-photo leg off`** *(41)*
   `src/constants/photos.ts`. `LOAD_FULL_PHOTO: boolean = false` with the §4.4b rationale,
   including why the explicit annotation must survive refactoring (TS2367).

5. **`feat(ui): show preview then full photo`** *(37)*
   `src/screens/PhotosScreen.tsx`. The seven-member `PreviewState`, the single `tiers` atom with
   functional updaters, the sequential thumb→full legs, the stacked absolute images with the
   180 ms `Animated` cross-fade on the top layer only (reduced-motion honoured), deletion of
   `styles.imageHidden`, the `Image.prefetch` seeding from §4.4a, the corner badge, and the
   extended identity-stability comment citing the RNW line numbers.

6. **`test(ui): cover two-tier photo preview`** *(40)*
   `src/screens/__tests__/photos-screen.test.tsx`, `src/utils/__tests__/photos.test.ts`.
   The full §4.8-equivalent matrix below, including the handler-identity regression test.

Test detail for commit 6 (`@testing-library/react-native`, already a devDependency; `Image` is a
host string in the RN mock at `jest.setup.ts:51`, so props are readable from the tree):

- **Handler identity (the §4.6 regression guard).** Render with a cache miss, capture the full
  `<Image>`'s `onLoad`/`onError`/`onLoadStart` props, fire the thumb's `onLoad`, re-read them, and
  assert `Object.is` on all three. This test is the only thing standing between the feature and a
  silent performance regression; label it as such in a comment.
- Cache hit → the thumb `<Image>` renders a `file://` uri and **no** download is attempted.
- Cache miss → `downloadFileAsync` called once with `?size=preview`; on resolve the thumb renders
  `file://`.
- `cacheThumb` rejects → thumb renders the **network** `?size=preview` URL, no error text, and the
  full leg still runs.
- Thumb `onLoad` → the full `<Image>` mounts with the **un-parameterised** URL; thumb stays
  mounted; the full layer's opacity starts at 0 and only animates up from its own `onLoad`.
- Full `onLoad` → full is opaque, thumb still mounted, `photos.loadFailed` absent.
- Full `onError` while thumb is `'ok'` → **`photos.loadFailed` is NOT rendered** and the thumb is
  still on screen (AC 6, the single most important assertion in the suite).
- Both legs fail → `photos.loadFailed` + Retry; Retry bumps the nonce and both legs restart.
- Thumb timeout under fake timers → promotes to the full leg with no user-visible text.
- `previewReachable` false → `photos.waitingForWifi`, no download attempted.
- **`X-Photo-Size: full` suppresses the second leg (O-4).** `cacheThumb` resolves
  `{ uri, size: 'full' }` → the tree contains exactly **one** `Image`, `previewState` is `photo`,
  and no request is made for the un-parameterised URL. Mirror case: `size: 'preview'` mounts two.
  Third case: header absent but readable → treated as `'full'`, second leg suppressed. **Fourth,
  and the one that guards a real regression:** `size: 'unknown'` (header-blind fallback path) →
  the second leg **does** run. Without this case the app would never leave preview resolution.
- **Reveal.** The full layer's opacity animates from 0 only after its own `onLoad`; with
  reduce-motion enabled it jumps to 1 with no animation; the bottom layer's opacity is never
  touched in either case.
- **Prefetch seeding.** A successful thumb `onLoad` calls `Image.prefetch` exactly once for that
  URI, and not again on re-render or on a second mount of the same photo.
- **Epoch reset.** A device whose stored latest id is 42 reports a new id of 1 → every cached
  thumb for that device is purged before the new one is written, and a subsequent
  `getCachedThumb(deviceId, 1)` is a miss rather than a hit on the pre-reset photo 1. Add the
  mirror case: an id of 43 after 42 purges nothing.
- `photo-cache` unit tests: key sanitisation of a colon-bearing device id, per-device isolation of
  the same photo id, prune keeps the newest N, prune drops entries past `PHOTO_CACHE_MAX_AGE_MS`,
  `purgeDeviceThumbs` leaves another device's entries alone, a `.part` left behind is never
  returned as a hit, and every failure mode returns `null` rather than throwing.

**Both flag states are covered, and the flag-on path is not optional.** `feature.md` still
asserts the full photo reaching the screen, so nine screen tests force `LOAD_FULL_PHOTO` on via a
`defineProperty` getter over the mocked constants module (a plain spread would invoke the getter
while building the module object, before the flag holder exists). Five more assert the shipped
default: no full request is issued, a settled thumb is terminal with no leftover badge or retry
affordance, a failed thumb reaches `'error'` instead of spinning, a substituted full photo still
displays, and the disk cache still short-circuits.

Also assert, in the screen suite, that the reveal is a **flip and not a source swap**: after the
full leg loads there are still two `Image` elements in the tree with distinct `source.uri` values
(one `file://` or `?size=preview`, one un-parameterised), not one element whose `source` changed.
That is the cheapest possible guard against someone "simplifying" §4.4 back into a single image.

## 6. E2E Test Plan

Journeys extend the existing suites; nothing is renamed. Both harnesses are affected by one
change that must be called out before the scenarios:

> **The existing Maestro by-elimination assertion becomes weaker and must be reinforced.**
> `wifi-ap-photo.yaml:108-116` pins `previewState === 'photo'` by asserting the absence of every
> other state's copy. With two tiers, `thumbOnly` (thumb visible, full leg failed) shows none of
> those strings either — so the flow would pass while the full photo never arrived. The new
> `photos.loadingFull` string (§4.9) is what restores the discrimination.

### Web — `ui/tests/e2e/web/tests/capture.spec.ts` (extended)

**Scope limit, stated up front: the web suite cannot exercise the flag-on path.**
`LOAD_FULL_PHOTO` is a compiled-in constant, so a browser test has no way to flip it. Full-leg
coverage therefore lives in the jest suite (§5), which can. The web suite covers the shipped
default plus every contract surface the default still touches — `?size=preview`, `X-Photo-Size`,
and the device's freedom to substitute the full photo. See §3 *Round-4 note* for the build-time
override that would close the gap if `@main` wants it.

Two harness notes for `@e2e-web`, both already applied:

- Route photos with a **URL predicate**, not a glob. The two levels differ only by the `size`
  query parameter, and Playwright's handling of `?` in globs has changed between versions. The
  predicate router also gives each level its own body, its own delay and its own request count.
- Serve decoder-valid JPEG bytes for both levels — react-native-web only fires `onLoad` for bytes
  the decoder accepts, as the file's own comment at `:20-23` records.

1. **`02_nominal_capture` — the preview is shown and nothing else is asked for.**
   - *Assertions*: the accessible image is visible; `photos.loading` is gone; **neither**
     `photos.loadingFull` nor `photos.retryFullPhoto` survives, which is the regression guard for
     the §4.4b state machine (without it the card strands under a permanent badge); the
     full-resolution route was hit **zero** times.
2. **`02_nominal_capture` — the preview level is requested at the contract URL.**
   - *Assertions*: `/photos/1?size=preview` was requested and the un-parameterised `/photos/1`
     was **not**. Asserting the absence matters as much as the presence: the full level keeping no
     query string is what keeps pre-existing cache entries and older clients valid.
3. **`03_robustness_and_limits` — a substituted full photo is displayed.**
   - *Simulated state*: `?size=preview` answered `200` with `X-Photo-Size: full`.
   - *Assertions*: the picture is shown, no error copy, no progress affordance. Independent of the
     flag — whatever the device sent is displayed.
   - *Ties to*: `feature.md` §2 "the user must never meet an error that only exists because of
     this feature".
4. **`03_robustness_and_limits` — a preview that cannot be fetched fails visibly.**
   - *Simulated state*: `?size=preview` → `503`.
   - *Assertions*: `photos.loadFailed` plus a working Retry, and the capture control still
     enabled. With the leg off the preview is the only source, so this is a hard failure rather
     than something the full leg quietly covers (§4.4b).
5. **Regression — Bluetooth mode is untouched.** The existing
   `'captures over Bluetooth via the CAPTURE opcode'` test must pass **unmodified**.

### Android — hardware photo journey (BLOCKED: the flow no longer exists)

**`ui/tests/e2e/android/flows/wifi-ap-photo.yaml` was deleted by the hotspot migration merge
(`b80a130`).** It existed at `e7a3c48` and is absent at `b80a130`; no replacement photo flow
landed with it, so `ui/tests/e2e/android/flows/` currently has **no hardware coverage of the
photo path at all**. The two-tier waits and the `thumbOnly` handling this spec previously
specified against that file went with it.

This is not a consequence of this feature and `@ui` has not recreated the flow —
`ui/tests/e2e/android/` is `@e2e-android`'s file. Logged in `negotiation.log`. What a replacement
must carry, so it is not lost:

- **A short budget on `photos.loading`.** It clears as soon as the preview lands (~10 KB against
  250-500 KB), which is this feature's acceptance on hardware. 10 s, not the old 40 s: if the
  preview cannot cross the link in ten seconds the feature has not delivered and the flow should
  say so.
- **No spinner asserted VISIBLE, at either level.** The deleted flow's own comment recorded that
  capture is too fast to poll; the preview level is faster still.
- **`photos.retryFullPhoto` ('Load the full photo') in the elimination set — but only once
  `LOAD_FULL_PHOTO` is on.** While the default is off, `thumbOnly` is unreachable (§4.4b), so a
  flow written today needs only `photos.loading`, `photos.loadFailed`, `photos.captureFailed`,
  `photos.empty` and the reachability copy. The moment the default flips, `photos.loadingFull`
  and `photos.retryFullPhoto` must join the set, or the by-elimination assertion silently stops
  distinguishing "full photo shown" from "preview shown, full photo failed" — both render nothing
  but an image.
- **A re-open leg.** Navigating away and back after a capture, asserting the picture returns with
  `photos.loading` never appearing, is the only place the on-disk cache is exercised on real
  hardware: the jest suite mocks `expo-file-system` and the web suite has no disk cache at all.
  It is also the only place the `expo/fetch` → `File.writableStream()` pipe runs for real.

## 7. Examples

`ui/examples/` holds three standalone reference apps — `BleRTKSample`,
`expo-ble-scan-advertise-example` and `BLEColorSimulator`. All three are **BLE-transport
samples**; none contains an image, an HTTP fetch or a filesystem write, so **none is relevant to
this feature** and none should be cited as precedent for it. The examples this plan actually
mirrors are all in-tree and all verified at review time:

- **Platform-variant module whose native half owns an exclusive import** —
  `ui/src/utils/export-logs.tsx` (imports `expo-file-system`'s `File`/`Paths` and
  `expo-sharing`, writes into `Paths.cache`, lines 1-34) alongside
  `ui/src/utils/export-logs.web.tsx`. This is the exact shape and the exact justification for
  `photo-cache.ts` / `photo-cache.web.ts` (§4.3), and it is the only `.web.*` variant in `src/`
  today.
- **Streaming a response into a file without buffering it** — `expo/fetch`'s WHATWG body piped
  into `File.writableStream(): WritableStream<Uint8Array>` (`build/File.d.ts:~102`). **No in-tree
  precedent yet**: `export-logs.tsx:25` writes a whole string in one `file.write()`, which is
  right for a log export and wrong here. §4.3a is this app's first streaming write — treat the
  `pipeTo` as the one step to verify on device before relying on it, and take the §4.3a fallback
  plus a `negotiation.log` `issue:` line if it does not hold.
- **`expo-file-system` SDK 57 `File`/`Directory`/`Paths` API in this repo** —
  `export-logs.tsx:20-25` (`new File(Paths.cache, name)`, `file.exists`, `file.delete()`,
  `file.create()`, `await file.write(…)`, `file.uri`). The classic `FileSystem.*` API is gone;
  everything in §4.3 uses this surface, plus `File.downloadFileAsync`
  (`node_modules/expo-file-system/build/File.d.ts:19-40`), `DownloadOptions.signal`/`headers`
  (`build/NetworkTasks.types.d.ts:14-38`) and `Directory.list()` (`build/Directory.d.ts:32-36`).
- **The identity-stable-handler hazard and its fix** — `ui/src/screens/PhotosScreen.tsx:159-191`
  (the comment plus the three `useCallback`s keyed on `imageKey`). §4.6 extends this pattern to
  two tiers; the mechanism it protects against is at
  `node_modules/react-native-web/dist/exports/Image/index.js:262` (the effect dep list) and
  `:227,254-261` (`abortPendingRequest`).
- **The effect-keyed-on-identity-stable-fields rule** — `PhotosScreen.tsx:102-114`
  (`deviceId`/`bleConnected` extracted because `updateDevice` rebuilds `Device` on every patch).
  §4.5's thumb effect follows it verbatim.
- **Tolerating a transient reachability blip rather than unmounting `<Image>`** —
  `PhotosScreen.tsx:49-60` (`previewReachable` accepts `wifiState === 'error'`). Unchanged by
  this feature and now protecting a *visible* photo, not just buffered bytes.
- **Keyed-status state with a stale-key guard** — `PhotosScreen.tsx:65-68,193-194`
  (`previewStatus: { key, status }`). §4.4's `tiers` atom is the same idea widened to two legs.
- **Fixed-geometry preview card** — `PhotosScreen.tsx:439-445` (`previewCard`: `minHeight: 220`,
  `aspectRatio: 4/3`, `overflow: 'hidden'`) and `:458` (`image: { width: '100%', height: '100%' }`).
  This is what makes the swap layout-neutral (§4.4), and `:459` (`imageHidden`) is what §4.4
  deletes.
- **Per-device keyed persisted store** — `ui/src/stores/photos-store.ts:6,14-17`
  (`latestByDeviceId`), with the MMKV adapter at `ui/src/utils/mmkv.ts`. The reason §4.3's cache
  key includes the device id.
- **Client-side timeout for a device-paced operation** — `ui/src/constants/ble.ts:260-267`
  (`PHOTO_CAPTURE_TIMEOUT_MS`, with its rationale as a doc comment) and
  `ui/src/services/http-retry.ts:1-18` (`HTTP_TIMEOUTS_MS` ladder, and the comment recording that
  BLE/Wi-Fi coexistence starvation no longer applies). `PHOTO_THUMB_TIMEOUT_MS` (§4.2) follows
  the same documented-constant convention.
- **`AbortController` + timeout wrapper** — `ui/src/services/http-retry.ts:88-116`
  (`fetchWithTimeout`). §4.5 arms `DownloadOptions.signal` the same way; it does **not** route the
  download through `withHttpRetries`, because `downloadFileAsync` is not a `fetch`.
- **Cleartext policy the download inherits** — `ui/plugins/with-local-http.js` (permissive
  `<base-config>`, with the SCOPE comment explaining why a per-host whitelist cannot express a
  DHCP-assigned device IP). No change needed for §4.3.
- **`accessibilityLabel`-only convention, zero `testID`s** — `PhotosScreen.tsx:312,367,387,423`.
  §4.9's single-visible-label rule preserves it and keeps `capture.spec.ts:96` and the Maestro
  `text:` matchers working.
- **Playwright route for the image, which bypasses the fetch stub** —
  `ui/tests/e2e/web/tests/capture.spec.ts:20-23` (the comment), `:35-42` (`TINY_JPEG`), `:74`
  (`page.route`). §6 extends exactly this.
- **Maestro by-elimination preview assertion** —
  `ui/tests/e2e/android/flows/wifi-ap-photo.yaml:101-116`, plus `:66-74` on why a spinner is never
  asserted visible. §6 reinforces the first and respects the second.
