import { PHOTO_CACHE_MAX_AGE_MS, PHOTO_CACHE_MAX_ENTRIES } from '@/constants/photos';
import {
  download,
  listStored,
  makeStore,
  pruneByCount,
  purgeDevice,
  readStored,
  type PhotoSizeLevel,
} from '@/utils/photo-store-fs';

/**
 * On-disk cache for photo thumbs (`?size=preview`), native only.
 *
 * This file is the thumb cache's POLICY; the filesystem mechanics it runs on
 * live in `photo-store-fs.ts`, shared with the full-photo archive. What makes
 * this store itself is right here and is deliberately short: an OS-reclaimable
 * root, a preview-only acceptance rule, and a count bound.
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

/** Log prefix, kept stable so existing console output stays greppable. */
const TAG = 'photo-cache';

/**
 * Thumbs live under the OS cache directory, which the system may reclaim at any
 * time. That is the right trade for a preview: losing one costs a re-download of
 * ~10 KB. The full archive makes the opposite choice, for the opposite reason.
 */
const THUMBS = makeStore('cache', 'photo-thumbs');

export type { PhotoSizeLevel };

export type CachedThumb = { uri: string; level: PhotoSizeLevel } | null;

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
  const stored = readStored(THUMBS, deviceId, photoId, TAG);
  return stored === null ? null : { uri: stored.uri, level: 'preview' };
}

/**
 * Fetch a thumb and cache it, returning a `file://` URI plus the level the
 * device actually served.
 */
export async function cacheThumb(
  deviceId: string,
  photoId: number,
  url: string,
  signal: AbortSignal,
): Promise<CachedThumb> {
  const result = await download(
    THUMBS,
    deviceId,
    photoId,
    url,
    signal,
    // A full photo must never be stored under a thumb key: the next
    // `getCachedThumb` would report it as a preview and the screen would never
    // fetch the real full photo.
    (served) => (served === 'preview' ? 'store' : 'reject'),
    TAG,
  );

  if (result === null) {
    return null;
  }
  if (result.kind === 'rejected') {
    // The device answered a preview request with the full photo. Nothing was
    // written; the caller re-requests through the ordinary full-resolution path
    // and meanwhile renders the network URL, which IS the full photo.
    return { uri: url, level: 'full' };
  }

  pruneByCount(THUMBS, PHOTO_CACHE_MAX_ENTRIES, PHOTO_CACHE_MAX_AGE_MS, TAG);
  return { uri: result.uri, level: 'preview' };
}

/** Every cached thumb on disk for one device. Used to reconcile against the index. */
export function listCachedThumbs(deviceId: string): { id: number; bytes: number }[] {
  return listStored(THUMBS, deviceId, TAG);
}

/**
 * Drop every cached thumb for one device, after a counter reset.
 *
 * The archive is purged separately by its own module: the two stores have
 * independent lifetimes, and a caller that means "this device restarted" must
 * say so to both rather than have one silently imply the other.
 */
export function purgeDeviceThumbs(deviceId: string): void {
  purgeDevice(THUMBS, deviceId, TAG);
}
