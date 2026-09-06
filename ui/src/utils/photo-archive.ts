import { PHOTO_ARCHIVE_MAX_BYTES, PHOTO_ARCHIVE_MIN_FREE_BYTES } from '@/constants/photos';
import {
  availableBytes,
  download,
  listStored,
  makeStore,
  pruneByBytes,
  purgeDevice,
  readStored,
} from '@/utils/photo-store-fs';

/**
 * On-disk archive for full-resolution photos, native only.
 *
 * The sibling of `photo-cache.ts` and its deliberate opposite on all three
 * axes, because the two stores exist for opposite reasons:
 *
 *   - the preview cache lives under the OS cache directory and expects to be
 *     reclaimed; the archive lives under the document directory, because the
 *     whole promise of the feature is that a photo fetched once stays fetched;
 *   - the cache accepts only previews; the archive accepts only full photos.
 *     Each refuses the other's level for the same reason: bytes stored under a
 *     key that implies a different level of detail corrupt the store
 *     permanently, since every later read trusts the key;
 *   - the cache is bounded by entry count; the archive by bytes and by the free
 *     space it leaves behind.
 *
 * Everything they share — the `.part`-then-rename write, `X-Photo-Size`
 * inspection, filename derivation, per-device purge — is in
 * `photo-store-fs.ts`, and the never-throws contract comes with it.
 *
 * `photo-archive.web.ts` is the browser half: there is no archive on web, and
 * there cannot be one.
 */

/** Log prefix, matching the store's module name. */
const TAG = 'photo-archive';

/**
 * Full photos live under the DOCUMENT directory, not the cache directory.
 *
 * This is the one place the two stores' roots differ and it is the whole
 * argument for the archive existing: a photo the device has already given must
 * not be asked for twice, and a cache the OS may empty at any moment cannot
 * promise that. The cost is that this storage is the app's responsibility —
 * hence the byte budget and the free-space guard below, which the cache does
 * not need.
 */
const ARCHIVE = makeStore('document', 'photo-full');

export type ArchivedPhoto = { uri: string; bytes: number } | null;

/**
 * Whether this platform can keep full photos at all.
 *
 * `false` on web, where there is no filesystem to keep them in. The sync engine
 * reads this before its full-photo phase: without it, every photo would earn
 * three futile 250-500 KB requests before being parked — spending the very link
 * the engine exists to protect, to store nothing.
 */
export const ARCHIVE_AVAILABLE = true;

/**
 * Synchronous lookup, so a tile can consult the archive during render without
 * an extra state round trip — the same two-stat probe the preview cache does.
 */
export function getArchivedPhoto(deviceId: string, photoId: number): ArchivedPhoto {
  return readStored(ARCHIVE, deviceId, photoId, TAG);
}

/** Every full photo on disk for one device. Used to reconcile against the index. */
export function listArchivedPhotos(deviceId: string): { id: number; bytes: number }[] {
  return listStored(ARCHIVE, deviceId, TAG);
}

/**
 * Fetch a full photo into the archive.
 *
 * Returns `null` on every failure, including a refusal to write for lack of
 * space: the caller's response is identical in all of them — leave the photo at
 * the level it already has and try again later — so distinguishing them here
 * would only invite a caller to act on the difference.
 */
export async function archivePhoto(
  deviceId: string,
  photoId: number,
  url: string,
  signal: AbortSignal,
): Promise<ArchivedPhoto> {
  const free = availableBytes(TAG);
  if (free !== null && free < PHOTO_ARCHIVE_MIN_FREE_BYTES) {
    console.warn(`[${TAG}] skipping ${photoId}: ${free} bytes free`);
    return null;
  }

  const result = await download(
    ARCHIVE,
    deviceId,
    photoId,
    url,
    signal,
    // A preview must never be stored under a full-photo key: every later read
    // would report the archive holds the full photo, and the real one would
    // never be fetched. The exact mirror of the cache's rule.
    (served) => (served === 'full' ? 'store' : 'reject'),
    TAG,
  );

  if (result === null || result.kind === 'rejected') {
    return null;
  }

  pruneByBytes(ARCHIVE, PHOTO_ARCHIVE_MAX_BYTES, TAG);
  return readStored(ARCHIVE, deviceId, photoId, TAG);
}

/**
 * Drop every archived photo for one device, after a counter reset.
 *
 * Called alongside `purgeDeviceThumbs`, never instead of it: the two stores
 * have independent lifetimes and a caller that means "this device restarted"
 * must say so to both.
 */
export function purgeDeviceArchive(deviceId: string): void {
  purgeDevice(ARCHIVE, deviceId, TAG);
}
