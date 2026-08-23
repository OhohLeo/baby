import { Directory, File, Paths } from 'expo-file-system';
import { fetch } from 'expo/fetch';
import { PHOTO_CACHE_MAX_AGE_MS, PHOTO_CACHE_MAX_ENTRIES } from '@/constants/photos';

/**
 * On-disk cache for photo thumbs (`?size=preview`), native only.
 *
 * See `photo-cache.web.ts` for the browser half, which has no storage to offer:
 * `expo-file-system` on web is a warn-only stub (every method `console.warn`s,
 * `Paths.cache` warns from its getter), so this file's imports must never reach
 * the web bundle. That is why this is a platform variant rather than a
 * `Platform.OS` branch — a runtime check cannot stop a module-level import.
 *
 * CONTRACT WITH THE CALLER, and the rule that must not be broken: nothing here
 * ever throws. Every failure — directory unavailable, download failed, rename
 * failed, OS reclaimed the cache mid-read, disk full — is logged and returns
 * `null`, and the screen then renders the network URL directly. The degraded
 * path is not a special case; it is what web always does, so it is exercised by
 * the whole web E2E suite on every run.
 */

/** Subdirectory of the OS cache dir. Reclaimable by the system at any time. */
const CACHE_DIR_NAME = 'photo-thumbs';

/** Suffix for an in-flight download, renamed into place only once complete. */
const PART_SUFFIX = '.part';

/** A stale `.part` older than this is debris from an interrupted download. */
const PART_STALE_MS = 60_000;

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

export type CachedThumb = { uri: string; level: PhotoSizeLevel } | null;

/** Response header the device reports the served level of detail in. */
const SIZE_HEADER = 'X-Photo-Size';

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
 * counter reset it does not — that is what `purgeDeviceThumbs` handles.
 */
function keyFor(deviceId: string, photoId: number): string {
  return `${sanitize(deviceId)}-${photoId}.jpg`;
}

function cacheDir(): Directory {
  return new Directory(Paths.cache, CACHE_DIR_NAME);
}

/** Best-effort `mkdir -p`. Returns false if the directory is unusable. */
function ensureDir(dir: Directory): boolean {
  try {
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    return true;
  } catch (err) {
    console.warn('[photo-cache] cache directory unavailable', err);
    return false;
  }
}

/**
 * Synchronous cache lookup, so the screen can consult it during render without
 * an extra state round trip. A hit means COMPLETE bytes: an interrupted
 * download only ever leaves a `.part`, never a truncated destination file.
 *
 * A hit is always reported as 'preview'. The bytes were only written after
 * `X-Photo-Size` confirmed a preview (see `cacheThumb`); a full-photo
 * substitution is never cached under a thumb key.
 */
export function getCachedThumb(deviceId: string, photoId: number): CachedThumb {
  try {
    const file = new File(cacheDir(), keyFor(deviceId, photoId));
    if (file.exists && file.size > 0) {
      return { uri: file.uri, level: 'preview' };
    }
  } catch (err) {
    console.warn('[photo-cache] read failed', err);
  }
  return null;
}

/**
 * Fetch a thumb and cache it, returning a `file://` URI plus the level the
 * device actually served.
 *
 * Uses `expo/fetch` piped into the file's `writableStream()` rather than
 * `File.downloadFileAsync` for one reason: `downloadFileAsync` exposes NO
 * response headers, so it cannot read `X-Photo-Size` and cannot tell a real
 * preview from a full-photo substitution. Piping keeps the zero-buffering
 * property that matters — one chunk in flight, never the whole response on the
 * JS heap — while making the header readable.
 *
 * Writes to a `.part` sibling and renames only on success. Downloading straight
 * to the destination would leave a truncated JPEG that every later
 * `getCachedThumb` would serve as a valid hit, corrupting that photo forever.
 */
export async function cacheThumb(
  deviceId: string,
  photoId: number,
  url: string,
  signal: AbortSignal,
): Promise<CachedThumb> {
  const dir = cacheDir();
  if (!ensureDir(dir)) {
    return null;
  }

  const key = keyFor(deviceId, photoId);
  const dest = new File(dir, key);
  const part = new File(dir, `${key}${PART_SUFFIX}`);

  try {
    const response = await fetch(url, { signal });
    if (!response.ok || response.body == null) {
      console.warn(`[photo-cache] thumb request failed: ${response.status}`);
      return null;
    }

    // Absent header => pre-feature firmware => it served the full photo.
    const level: PhotoSizeLevel =
      response.headers.get(SIZE_HEADER) === 'preview' ? 'preview' : 'full';

    if (level === 'full') {
      // A full photo must never be stored under a thumb key: the next
      // `getCachedThumb` would report it as a preview and the screen would
      // never fetch the real full photo. Drain nothing, cache nothing — the
      // caller re-requests through the ordinary full-resolution path.
      await response.body.cancel().catch(() => undefined);
      return { uri: url, level: 'full' };
    }

    if (part.exists) {
      part.delete();
    }
    part.create({ intermediates: true, overwrite: true });
    await response.body.pipeTo(part.writableStream());
    part.moveSync(dest, { overwrite: true });

    void prune(dir);
    return { uri: dest.uri, level: 'preview' };
  } catch (err) {
    console.warn('[photo-cache] thumb download failed', err);
    try {
      if (part.exists) {
        part.delete();
      }
    } catch {
      // Nothing more to do — a stale `.part` is reaped by `prune`.
    }
    return null;
  }
}

/**
 * Drop every cached thumb for one device.
 *
 * Called when a new photo id arrives that is NOT greater than the latest id
 * already recorded for that device. The counter is monotonic within a device
 * lifetime, so a non-monotonic id proves the identifier namespace restarted
 * (NVS erase, SD swap) and every cached thumb for that device may now belong to
 * a different picture. Costs no contract change and no extra request.
 */
export function purgeDeviceThumbs(deviceId: string): void {
  const prefix = `${sanitize(deviceId)}-`;
  try {
    const dir = cacheDir();
    if (!dir.exists) {
      return;
    }
    for (const entry of dir.list()) {
      if (entry instanceof File && entry.name.startsWith(prefix)) {
        entry.delete();
      }
    }
  } catch (err) {
    console.warn('[photo-cache] purge failed', err);
  }
}

/**
 * Bound the cache by count and age, and reap stale `.part` debris.
 *
 * Runs AFTER a successful write, never on mount: directory IO on mount would
 * delay the first paint, which is the one thing this feature exists to protect.
 */
function prune(dir: Directory): void {
  try {
    const now = Date.now();
    const files = dir.list().filter((entry): entry is File => entry instanceof File);

    const keep: File[] = [];
    for (const file of files) {
      const modified = file.lastModified ?? 0;
      if (file.name.endsWith(PART_SUFFIX)) {
        if (now - modified > PART_STALE_MS) {
          file.delete();
        }
        continue;
      }
      if (now - modified > PHOTO_CACHE_MAX_AGE_MS) {
        file.delete();
        continue;
      }
      keep.push(file);
    }

    keep.sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0));
    for (const file of keep.slice(PHOTO_CACHE_MAX_ENTRIES)) {
      file.delete();
    }
  } catch (err) {
    console.warn('[photo-cache] prune failed', err);
  }
}
