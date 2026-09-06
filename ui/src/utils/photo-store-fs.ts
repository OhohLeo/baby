import { Directory, File, Paths } from 'expo-file-system';
import { fetch } from 'expo/fetch';

/**
 * The filesystem half of every on-disk photo store, native only.
 *
 * Two stores are built on this — the preview cache (`photo-cache.ts`) and the
 * full-photo archive (`photo-archive.ts`) — and they are ONE algorithm with two
 * policies. What differs between them is genuinely small: which root directory
 * they live under, which level of detail they accept, and how they bound their
 * own size. Everything else — filename derivation, the `.part`-then-rename
 * write, header inspection, per-device purging — is identical, and duplicating
 * it would put two copies of a fiddly invariant in the codebase where one
 * could drift from the other.
 *
 * There is no `.web.ts` variant of this file and there must not be one:
 * `expo-file-system` on web is a warn-only stub, so both stores stop at their
 * own web variants and nothing on web ever imports this module.
 *
 * CONTRACT WITH THE CALLER, inherited by both stores and not to be broken:
 * nothing here ever throws. Every failure — directory unavailable, download
 * failed, rename failed, OS reclaimed the cache mid-read, disk full — is
 * logged and returns `null` or a falsy result, and the screen then renders the
 * network URL directly. The degraded path is not a special case; it is what
 * web always does, so it is exercised by the whole web E2E suite on every run.
 */

/** Suffix for an in-flight download, renamed into place only once complete. */
const PART_SUFFIX = '.part';

/** A stale `.part` older than this is debris from an interrupted download. */
const PART_STALE_MS = 60_000;

/** Response header the device reports the served level of detail in. */
const SIZE_HEADER = 'X-Photo-Size';

/**
 * Which level of detail the bytes actually are.
 *
 * THREE states, not two, and the third one matters:
 *   - 'preview' / 'full' — `X-Photo-Size` was read. Per the contract an ABSENT
 *     header means firmware predating this feature, which ignores `?size=` and
 *     returns the full photo, so absent resolves to 'full'.
 *   - 'unknown' — headers were not readable AT ALL. Only the header-blind
 *     fallback path produces this. It must NOT collapse to 'full': doing so
 *     would suppress the full-resolution leg on every single request and pin
 *     the app at thumb resolution forever. 'unknown' proceeds to the full leg.
 */
export type PhotoSizeLevel = 'preview' | 'full' | 'unknown';

/**
 * A store's identity: where it keeps its files.
 *
 * `root` is resolved LAZILY, inside `dir()`, never at module load. `Paths.cache`
 * and `Paths.document` are getters, and reading one at import time would run
 * filesystem work during the first bundle evaluation — on web it would also
 * `console.warn` from a module that is not supposed to be reachable there.
 */
export type PhotoFileStore = {
  readonly dirName: string;
  readonly root: 'cache' | 'document';
  /**
   * Log prefix. On the store rather than on every call: it never varies per
   * call, and a `tag` parameter threaded through eight signatures is one a
   * caller could get wrong with nothing to catch it — logs silently attributed
   * to the other store.
   */
  readonly tag: string;
};

/** Bytes found on disk for one photo. `null` means no complete copy. */
export type StoredBytes = { uri: string; bytes: number } | null;

/**
 * What a store wants done with the level the device actually served.
 *
 * This is the ONLY behavioural difference between the preview cache and the
 * full archive, which is why it is a callback rather than a flag: each store
 * states its own rule at its own call site, beside the reason for it.
 */
export type SizeVerdict = 'store' | 'reject';

export type DownloadResult =
  /** Bytes are on disk at `uri`, and `served` is what the device said they are. */
  | { kind: 'stored'; uri: string; bytes: number; served: PhotoSizeLevel }
  /** The device served a level this store refuses to keep. Nothing was written. */
  | { kind: 'rejected'; served: PhotoSizeLevel }
  /** Anything went wrong. Already logged. */
  | null;

export function makeStore(
  root: 'cache' | 'document',
  dirName: string,
  tag: string,
): PhotoFileStore {
  return { root, dirName, tag };
}

function storeDir(store: PhotoFileStore): Directory {
  return new Directory(store.root === 'cache' ? Paths.cache : Paths.document, store.dirName);
}

/**
 * Device ids are BLE identifiers — a colon-separated MAC on Android — and `:`
 * is not portable in a filename. Everything outside a safe set becomes `_`.
 */
function sanitize(deviceId: string): string {
  return deviceId.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Cache key. Includes the device because the photo counter is PER DEVICE, so
 * two paired devices both have a photo 42.
 *
 * No ETag in the key: learning it needs the round trip the cache exists to
 * remove. Within one device lifetime the identifier is per-photo, never reused
 * and never overwritten, so (device, id) content-addresses the bytes. Across a
 * counter reset it does not — that is what `purgeDevice` handles.
 */
function keyFor(deviceId: string, photoId: number): string {
  return `${sanitize(deviceId)}-${photoId}.jpg`;
}

/** Best-effort `mkdir -p`. Returns false if the directory is unusable. */
function ensureDir(dir: Directory, tag: string): boolean {
  try {
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    return true;
  } catch (err) {
    console.warn(`[${tag}] cache directory unavailable`, err);
    return false;
  }
}

/**
 * Synchronous lookup, so a screen can consult a store during render without an
 * extra state round trip. A hit means COMPLETE bytes: an interrupted download
 * only ever leaves a `.part`, never a truncated destination file.
 */
export function readStored(store: PhotoFileStore, deviceId: string, photoId: number): StoredBytes {
  try {
    const file = new File(storeDir(store), keyFor(deviceId, photoId));
    if (file.exists && file.size > 0) {
      return { uri: file.uri, bytes: file.size };
    }
  } catch (err) {
    console.warn(`[${store.tag}] read failed`, err);
  }
  return null;
}

/**
 * Fetch one photo into the store, returning where the bytes landed and the
 * level the device actually served.
 *
 * Uses `expo/fetch` piped into the file's `writableStream()` rather than
 * `File.downloadFileAsync` for one reason: `downloadFileAsync` exposes NO
 * response headers, so it cannot read `X-Photo-Size` and cannot tell a real
 * preview from a full-photo substitution. Piping keeps the zero-buffering
 * property that matters — one chunk in flight, never the whole response on the
 * JS heap — while making the header readable.
 *
 * Writes to a `.part` sibling and renames only on success. Downloading straight
 * to the destination would leave a truncated JPEG that every later read would
 * serve as a valid hit, corrupting that photo forever.
 */
export async function download(
  store: PhotoFileStore,
  deviceId: string,
  photoId: number,
  url: string,
  signal: AbortSignal,
  accept: (served: PhotoSizeLevel) => SizeVerdict,
): Promise<DownloadResult> {
  const dir = storeDir(store);
  if (!ensureDir(dir, store.tag)) {
    return null;
  }

  const key = keyFor(deviceId, photoId);
  const dest = new File(dir, key);
  const part = new File(dir, `${key}${PART_SUFFIX}`);

  try {
    const response = await fetch(url, { signal });
    if (!response.ok || response.body == null) {
      console.warn(`[${store.tag}] request failed: ${response.status}`);
      return null;
    }

    // Absent header => pre-feature firmware => it served the full photo.
    const served: PhotoSizeLevel =
      response.headers.get(SIZE_HEADER) === 'preview' ? 'preview' : 'full';

    if (accept(served) === 'reject') {
      // Drain nothing, write nothing. Storing bytes under a key that means a
      // different level of detail corrupts the store permanently: every later
      // read reports the level the KEY implies, not the one on disk.
      await response.body.cancel().catch(() => undefined);
      return { kind: 'rejected', served };
    }

    if (part.exists) {
      part.delete();
    }
    part.create({ intermediates: true, overwrite: true });
    await response.body.pipeTo(part.writableStream());
    part.moveSync(dest, { overwrite: true });

    // Reported rather than re-stat'd: the caller needs the size, and asking the
    // filesystem again for something we just wrote is a syscall per download.
    return { kind: 'stored', uri: dest.uri, bytes: dest.size, served };
  } catch (err) {
    console.warn(`[${store.tag}] download failed`, err);
    try {
      if (part.exists) {
        part.delete();
      }
    } catch {
      // Nothing more to do — a stale `.part` is reaped by the prune helpers.
    }
    return null;
  }
}

/**
 * Drop every file this store holds for one device.
 *
 * Called when a new photo id arrives that is NOT greater than the latest id
 * already recorded for that device. The counter is monotonic within a device
 * lifetime, so a non-monotonic id proves the identifier namespace restarted
 * (NVS erase, SD swap) and every stored file for that device may now belong to
 * a different picture. Costs no contract change and no extra request.
 */
export function purgeDevice(store: PhotoFileStore, deviceId: string): void {
  const prefix = `${sanitize(deviceId)}-`;
  try {
    const dir = storeDir(store);
    if (!dir.exists) {
      return;
    }
    for (const entry of dir.list()) {
      if (entry instanceof File && entry.name.startsWith(prefix)) {
        entry.delete();
      }
    }
  } catch (err) {
    console.warn(`[${store.tag}] purge failed`, err);
  }
}

/** Split a listing into real files and stale `.part` debris, reaping the debris. */
function sweep(dir: Directory, now: number): File[] {
  const keep: File[] = [];
  for (const entry of dir.list()) {
    if (!(entry instanceof File)) {
      continue;
    }
    if (entry.name.endsWith(PART_SUFFIX)) {
      if (now - (entry.lastModified ?? 0) > PART_STALE_MS) {
        entry.delete();
      }
      continue;
    }
    keep.push(entry);
  }
  return keep;
}

/**
 * Bound a store by entry count and age, and reap stale `.part` debris.
 *
 * Runs AFTER a successful write, never on mount: directory IO on mount would
 * delay the first paint, which is the one thing these stores exist to protect.
 */
export function pruneByCount(store: PhotoFileStore, maxEntries: number, maxAgeMs: number): void {
  try {
    const dir = storeDir(store);
    const now = Date.now();
    const keep: File[] = [];
    for (const file of sweep(dir, now)) {
      if (now - (file.lastModified ?? 0) > maxAgeMs) {
        file.delete();
        continue;
      }
      keep.push(file);
    }

    keep.sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0));
    for (const file of keep.slice(maxEntries)) {
      file.delete();
    }
  } catch (err) {
    console.warn(`[${store.tag}] prune failed`, err);
  }
}

/**
 * Every photo this store holds for one device.
 *
 * Returns the `uri` alongside the id because the listing already has it —
 * callers that only got the id had to re-open every file to find out where it
 * was, which doubled the syscalls of a reconcile pass.
 */
export function listStored(
  store: PhotoFileStore,
  deviceId: string,
): { id: number; bytes: number; uri: string }[] {
  const prefix = `${sanitize(deviceId)}-`;
  const found: { id: number; bytes: number; uri: string }[] = [];
  try {
    const dir = storeDir(store);
    if (!dir.exists) {
      return found;
    }
    for (const entry of dir.list()) {
      if (!(entry instanceof File) || !entry.name.startsWith(prefix)) {
        continue;
      }
      if (entry.name.endsWith(PART_SUFFIX)) {
        continue;
      }
      // `<sanitized device>-<id>.jpg`. The device part may itself contain `-`,
      // so take the LAST segment rather than splitting from the left.
      const stem = entry.name.slice(prefix.length).replace(/\.jpg$/, '');
      const id = Number.parseInt(stem, 10);
      if (Number.isInteger(id) && String(id) === stem && entry.size > 0) {
        found.push({ id, bytes: entry.size, uri: entry.uri });
      }
    }
  } catch (err) {
    console.warn(`[${store.tag}] list failed`, err);
  }
  return found;
}

/**
 * Bound a store by total bytes, evicting oldest first.
 *
 * Deliberately measures the directory every time rather than carrying a running
 * total. A cached figure would be module state describing something the OS can
 * change underneath it — a reclaimed file, a purge, a second process — and when
 * it drifts high the store silently stops evicting, which is a worse failure
 * than the walk it saves. The walk costs a handful of milliseconds next to the
 * ~3 s download it follows.
 */
export function pruneByBytes(store: PhotoFileStore, maxBytes: number): void {
  try {
    const dir = storeDir(store);
    const files = sweep(dir, Date.now());

    let total = 0;
    for (const file of files) {
      total += file.size;
    }
    if (total <= maxBytes) {
      return;
    }

    // Oldest first: the archive fills newest-first, so the tail is both the
    // least recently written and the least likely to be looked at next.
    files.sort((a, b) => (a.lastModified ?? 0) - (b.lastModified ?? 0));
    for (const file of files) {
      if (total <= maxBytes) {
        return;
      }
      total -= file.size;
      file.delete();
    }
  } catch (err) {
    console.warn(`[${store.tag}] prune failed`, err);
  }
}

/**
 * Free space right now, or `null` if it cannot be determined.
 *
 * A store that keeps hundreds of megabytes must not be the reason a phone runs
 * out of room. `null` means "unknown", and an unknown must not block a write:
 * degrading to "carry on" matches the never-throws contract, where a failure to
 * measure is never itself a failure.
 */
export function availableBytes(store: PhotoFileStore): number | null {
  try {
    return Paths.availableDiskSpace;
  } catch (err) {
    console.warn(`[${store.tag}] free space unavailable`, err);
    return null;
  }
}
