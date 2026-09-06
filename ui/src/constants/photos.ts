/**
 * Tunables for the two-tier photo preview.
 *
 * Lives apart from `constants/ble.ts`, which is about the BLE link and already
 * carries fifteen timeouts. Everything here is about displaying and caching a
 * photo that has already been captured.
 */

/**
 * Ceiling on the THUMB leg (the `?size=preview` request), from the moment the
 * request is issued to the moment its bytes are on disk.
 *
 * Deliberately far shorter than `PHOTO_PREVIEW_TIMEOUT_MS` (20 s), which bounds
 * the FULL leg. The two expiries mean different things:
 *
 *   - Thumb expiry is NOT a user-visible error. It silently promotes to the
 *     full leg, which is exactly today's behaviour, so declaring it early costs
 *     nothing and stops a broken cheap leg from delaying the representation
 *     that actually matters on a server that serves one connection at a time.
 *   - Full-leg expiry, when nothing is on screen, IS the user-visible error, so
 *     it keeps the conservative bound.
 *
 * 8 s sizing: `esp32_spec.md` puts the preview at 6-14 KB (hard-capped at 32 KB
 * by the device's `PREVIEW_MAX_BYTES`) and measures SoftAP throughput at
 * ~0.9 Mbit/s, so ~90 ms of wire time. The device may additionally sit in its
 * own bounded wait for an in-progress preview (`HTTP_PREVIEW_WAIT_TIMEOUT_MS`,
 * 1500 ms) before answering. 8 s leaves a large margin over both.
 */
export const PHOTO_THUMB_TIMEOUT_MS = 8_000;

/**
 * How many thumbs the on-disk cache keeps, newest first.
 *
 * Bounded by COUNT rather than bytes: thumbs are near-constant size, and a
 * count is the direct answer to "how many recently viewed photos are worth
 * keeping ready in the app". 20 x ~10 KB is ~200 KB in a directory the OS is
 * free to reclaim at any time.
 */
export const PHOTO_CACHE_MAX_ENTRIES = 20;

/**
 * Age bound on a cached thumb.
 *
 * The primary defence against a device reissuing identifiers (NVS erase, SD
 * swap) is the monotonicity purge in `photo-cache.ts` — a new photo id at or
 * below the stored latest means the counter restarted. This is the backstop for
 * the one case monotonicity cannot see: a wipe followed by FEWER photos than
 * before, where the counter never revisits a cached id.
 */
export const PHOTO_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Cross-fade of the full-resolution layer over the thumb.
 *
 * Safe as a plain opacity fade only because both levels are derived from the
 * SAME captured frame (contract: same instant, same exposure, same aspect
 * ratio). The thumb layer stays FULLY opaque underneath throughout, so the
 * composite is sharp-over-soft in perfect registration and improves
 * monotonically — never a 50/50 average, never a contrast dip.
 *
 * If the device ever serves a preview from a SEPARATE exposure, this must
 * revert to an instant flip: two moments blended at intermediate opacity ghost
 * a moving subject and sweep a brightness step across the frame.
 */
export const PHOTO_REVEAL_DURATION_MS = 180;

/**
 * Whether the app fetches the full-resolution photo after the preview lands.
 *
 * The full-resolution leg is fully implemented, specified and tested — this is
 * its default, not its absence. Flipping this to `true` turns it on with no
 * other change: the layering, the cross-fade, the timeout, the `X-Photo-Size`
 * substitution handling and their tests are all present in the shipped code.
 *
 * Currently `false` because the link is the bottleneck (~0.9 Mbit/s over the
 * device hotspot, where the preview is ~10 KB against 250-500 KB for the full
 * photo). The archive is unaffected: the device still captures and stores the
 * full photo exactly as before, the app just does not pull it over the link.
 *
 * EXPLICITLY ANNOTATED `: boolean`, and it must stay that way. Inferred as the
 * literal `false`, TypeScript narrows `fullUri` to `null`, every
 * `fullUri !== null` test becomes provably false, and `tsc` fails the build
 * with TS2367 on code that is correct and deliberately reachable.
 *
 * Turning it OFF has one non-obvious consequence, handled in `PhotosScreen`:
 * the second leg never runs, so `full` stays `'idle'` forever. A settled thumb
 * is therefore the TERMINAL state, not an intermediate one. The screen derives
 * that from `fullUri === null` — the same condition that already covers the
 * device answering a preview request with the full photo, which means the same
 * thing: what is on screen is all that is coming.
 */
export const LOAD_FULL_PHOTO: boolean = false;

/**
 * Byte budget for the full-photo archive.
 *
 * Bounded by BYTES, not by count, unlike `PHOTO_CACHE_MAX_ENTRIES`. Previews
 * are near-constant size, so a count answers "how many recent photos are worth
 * keeping ready". Full photos run 250-500 KB each, so a count answers nothing
 * the user cares about — what runs out is space.
 *
 * 512 MB is roughly 1300 photos at the observed average. The point of the
 * feature is to KEEP them, so this is deliberately generous; eviction is
 * oldest-first, and losing a full costs only a re-download, never a picture on
 * the timeline (a preview is never evicted from here).
 */
export const PHOTO_ARCHIVE_MAX_BYTES = 512 * 1024 * 1024;

/**
 * Free space below which the archive stops writing.
 *
 * The budget above bounds what the archive keeps; this bounds what it is
 * willing to take from everything else on the phone. Without it, a device with
 * 200 MB free and a 512 MB budget would fill the disk and be within its rights.
 */
export const PHOTO_ARCHIVE_MIN_FREE_BYTES = 256 * 1024 * 1024;

/**
 * Whether the engine sweeps the whole archive for full photos in the
 * background, once every preview is present.
 *
 * EXPLICITLY ANNOTATED `: boolean`, and it must stay that way, for the same
 * reason as `LOAD_FULL_PHOTO`: inferred as the literal, TypeScript proves the
 * other branch dead and `tsc` fails with TS2367 on code that is correct and
 * deliberately reachable.
 *
 * The cost is real and worth stating where the switch is. At the ~0.9 Mbit/s
 * measured over the device hotspot a full photo is ~3.3 s of wire time, so 500
 * of them is ~28 minutes of saturated link on a server that takes one visitor
 * at a time, plus ~187 MB in a directory the OS will not reclaim. During that
 * window every `/status`, `/health` and `/capture` queues behind a photo.
 *
 * Three things keep that survivable and they are not optional:
 *   - `hold()` (see `photo-sync.ts`) silences the engine around anything the
 *     user asked for, so a capture never waits behind a background download;
 *   - the sweep runs only AFTER every preview is present, so the timeline is
 *     complete and browsable long before the link is busy;
 *   - it pauses on backgrounding, on link loss and on demand, and resumes from
 *     disk with nothing re-downloaded.
 *
 * Turning this off leaves the library fully usable: previews still stream in,
 * and the viewer still pulls a full photo on demand.
 */
export const SYNC_FULL_PHOTOS: boolean = true;

/**
 * Pause between requests, so the device's `loopTask` gets air.
 *
 * The device serves one connection at a time from `WebServer::handleClient` on
 * `loopTask`; back-to-back requests give that loop nothing else. This is small
 * enough to be invisible over hundreds of photos and large enough to matter.
 */
export const PHOTO_SYNC_GAP_MS = 150;

/**
 * Backoff after consecutive failures, indexed by failure count.
 *
 * Deliberately separate from `HTTP_RETRY_DELAYS_MS`, and photo-byte requests
 * are issued with a SINGLE-ATTEMPT budget rather than the default
 * `withHttpRetries` one: `HTTP_TIMEOUTS_MS` escalates 5/10/15/20 s with three
 * delays between, which against an unreachable device burns ~80 s per photo
 * before the queue even learns anything is wrong. One attempt plus this ladder
 * costs a fraction of that and reaches the same conclusion.
 */
export const PHOTO_SYNC_BACKOFF_MS = [1_000, 3_000, 10_000, 30_000] as const;

/** Entries per `GET /photos` page. Matches the contract's default. */
export const PHOTO_INDEX_PAGE_SIZE = 200;

/**
 * How many consecutive failures park a photo for the rest of the session.
 *
 * A photo the device will not give — a truncated file, a bad sector — must not
 * hold the queue at the head of the line forever. Parked means "skip it and
 * carry on", not "give up": the next session tries again from scratch.
 */
export const PHOTO_SYNC_MAX_ATTEMPTS = 3;

/** How long the completed sync readout stays on screen before disappearing. */
export const SYNC_READOUT_LINGER_MS = 5_000;

/**
 * Grid geometry, from the mockup: four square tiles edge to edge with hairline
 * gaps, so the photos read as one surface rather than a set of cards.
 *
 * Columns and gap are constants; the CELL is derived from the measured width of
 * the list (see `photo-timeline.ts`), because the rail, the scrubber and the
 * screen itself all differ between a phone, a tablet and a split screen.
 */
export const PHOTO_GRID_COLS = 4;
export const PHOTO_GRID_GAP = 3;

/**
 * Height of a sticky day header.
 *
 * A fixed number rather than a measurement, and that is what makes the whole
 * timeline layout exact: with one constant header height and one derived row
 * height, a prefix-sum table gives `getItemLayout` in O(1) and hands the
 * scrubber every month's offset before the first frame. Measuring would mean
 * knowing only the offsets of headers that have already rendered — which are
 * precisely the ones the scrubber does not need.
 */
export const PHOTO_DAY_HEADER_HEIGHT = 44;

/** Width of the scrubber rail. Reserved in the layout, never overlaid. */
export const SCRUBBER_WIDTH = 38;

/**
 * The archive must be at least this many screens tall before the scrubber
 * appears. Below it, ordinary scrolling is faster than aiming at a rail.
 */
export const SCRUBBER_MIN_SCREENS = 4;
