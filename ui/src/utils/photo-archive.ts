import { PHOTO_ARCHIVE_MIN_FREE_BYTES } from '@/constants/photos';
import {
  availableBytes,
  download,
  listStored,
  makeStore,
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
 *   - the cache is bounded by entry count; the archive is NOT BOUNDED AT ALL,
 *     only floored by the free space it refuses to take (see below).
 *
 * Everything they share — the `.part`-then-rename write, `X-Photo-Size`
 * inspection, filename derivation, per-device purge — is in
 * `photo-store-fs.ts`, and the never-throws contract comes with it.
 *
 * WHY THERE IS NO SIZE LIMIT HERE, and why adding one would be a bug: the
 * device deletes its own copy once this store confirms holding the photo, so
 * from that moment the phone holds the ONLY copy. Evicting is then not
 * reclaiming a cache, it is destroying a photograph — silently, oldest first,
 * which is the worst possible order. When space runs short the archive stops
 * ACCEPTING instead (`canArchive`), the device keeps its copies, and nothing is
 * lost; the pipeline stalls visibly rather than eating its own tail.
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
const ARCHIVE = makeStore('document', 'photo-full', TAG);

export type ArchivedPhoto = { uri: string; bytes: number } | null;

/** Whether this platform has a filesystem to keep full photos in. `false` on web. */
const ARCHIVE_AVAILABLE = true;

/**
 * Whether the archive can take bytes right now.
 *
 * Every reason it cannot, in one place: no filesystem at all (web), or not
 * enough room left on this phone. The sync engine asks BEFORE issuing a
 * request, because the alternative is transferring 250-500 KB over the link the
 * engine exists to protect and then discarding it. `archivePhoto` keeps its own
 * free-space guard as a backstop — the answer can change between the question
 * and the write.
 */
export function canArchive(): boolean {
  if (!ARCHIVE_AVAILABLE) {
    return false;
  }
  const free = availableBytes(ARCHIVE);
  return free === null || free >= PHOTO_ARCHIVE_MIN_FREE_BYTES;
}

/**
 * Synchronous lookup, so a tile can consult the archive during render without
 * an extra state round trip — the same two-stat probe the preview cache does.
 */
export function getArchivedPhoto(deviceId: string, photoId: number): ArchivedPhoto {
  return readStored(ARCHIVE, deviceId, photoId);
}

/** Every full photo on disk for one device. Used to reconcile against the index. */
export function listArchivedPhotos(deviceId: string): {
  id: number;
  bytes: number;
  uri: string;
}[] {
  return listStored(ARCHIVE, deviceId);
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
  const free = availableBytes(ARCHIVE);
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
  );

  if (result === null || result.kind === 'rejected') {
    return null;
  }

  return { uri: result.uri, bytes: result.bytes };
}

/**
 * Drop every archived photo for one device, after a counter reset.
 *
 * Called alongside `purgeDeviceThumbs`, never instead of it: the two stores
 * have independent lifetimes and a caller that means "this device restarted"
 * must say so to both.
 */
export function purgeDeviceArchive(deviceId: string): void {
  purgeDevice(ARCHIVE, deviceId);
}
