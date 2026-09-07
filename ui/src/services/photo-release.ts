import { PHOTO_INDEX_PAGE_SIZE } from '@/constants/photos';
import { releasePhotos } from '@/services/http';
import { usePhotoIndexStore } from '@/stores/photo-index-store';
import { listArchivedPhotos } from '@/utils/photo-archive';

/**
 * Telling the camera it can let go of what this phone now holds.
 *
 * The camera is a holding area: a photo waits there until the phone has it at
 * full size, then the space comes back for the next one. Which makes this the
 * most dangerous call in the module — after it, the phone holds the only copy.
 *
 * So the rule is: claim only what has been VERIFIED ON DISK. Not what the index
 * says, not what the engine believes it downloaded, not what a store field
 * records — the files themselves. Everything else is a belief that can be
 * wrong, and being wrong here destroys photographs.
 */

/** Nothing has been confirmed yet, per device. Session-only, deliberately. */
const claimed = new Map<string, number>();

/**
 * The largest N such that the phone holds the full photo for EVERY indexed id
 * up to and including N.
 *
 * Contiguity is the whole point. The phone collects newest-first, so it
 * normally holds a suffix — and a suffix tells the camera nothing it can act
 * on, because releasing "everything below the top of what I have" would delete
 * the older photos the phone has NOT collected. Only an unbroken run from the
 * bottom can be claimed, and one gap in it stops the claim there.
 *
 * Returns 0 when nothing can be claimed, which is the common answer early on
 * and is not a failure.
 */
export function safeUpTo(deviceId: string): number {
  const index = usePhotoIndexStore.getState().byDevice[deviceId];
  if (index === undefined || index.photos.length === 0) {
    return 0;
  }

  // The disk, not the store. `listArchivedPhotos` reads the directory, so a
  // file the OS reclaimed, a write that never completed, or an archive cleared
  // between sessions all show up here as absent — which is exactly the case
  // that must stop the claim.
  const onDisk = new Set(listArchivedPhotos(deviceId).map((photo) => photo.id));
  const hidden = new Set(index.hiddenIds);

  // `photos` is id-descending; walk it from the oldest end upwards and stop at
  // the first photo the phone does not hold.
  let confirmed = 0;
  for (let i = index.photos.length - 1; i >= 0; i -= 1) {
    const { id } = index.photos[i]!;
    if (hidden.has(id)) {
      // Hidden on this phone means the user does not want it here, not that it
      // is safe to destroy upstream. Neither claim it nor let it block the run.
      continue;
    }
    if (!onDisk.has(id)) {
      break;
    }
    confirmed = id;
  }
  return confirmed;
}

/**
 * Tell the device to release everything the phone has confirmed, if that has
 * moved since the last time.
 *
 * Called after a pass of full-photo downloads rather than after each one: the
 * device answers one visitor at a time, and a request per photo would double
 * the control traffic on the link the transfer is already using.
 *
 * Returns the bound that was claimed, or `null` when there was nothing new to
 * say — which is most of the time.
 */
export async function releaseCollected(deviceId: string, baseUrl: string): Promise<number | null> {
  const confirmed = safeUpTo(deviceId);
  if (confirmed === 0) {
    return null;
  }
  const before = confirmed + 1;
  if ((claimed.get(deviceId) ?? 0) >= before) {
    return null;
  }

  // A single attempt, like every other request the engine issues: the retry is
  // the next pass, and this one is never urgent. Nothing is lost by deferring
  // it — the device simply keeps photos a little longer.
  const outcome = await releasePhotos(baseUrl, before, {
    timeoutsMs: [PHOTO_RELEASE_TIMEOUT_MS],
    retryDelaysMs: [],
  });
  if (outcome === null) {
    return null;
  }
  claimed.set(deviceId, before);
  return before;
}

/** Bound on one release call. It walks a directory; it is not a transfer. */
const PHOTO_RELEASE_TIMEOUT_MS = 10_000;

/** Test seam, and the reset a device change needs. */
export function forgetClaims(deviceId?: string): void {
  if (deviceId === undefined) {
    claimed.clear();
    return;
  }
  claimed.delete(deviceId);
}

export { PHOTO_INDEX_PAGE_SIZE };
