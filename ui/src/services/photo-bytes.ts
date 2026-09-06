import { getArchivedPhoto, listArchivedPhotos } from '@/utils/photo-archive';
import { getCachedThumb, listCachedThumbs } from '@/utils/photo-cache';

/**
 * Which bytes of each photo this phone actually holds.
 *
 * DELIBERATELY NOT PERSISTED, and not a zustand store either. Three separate
 * reasons, any one of which would be enough:
 *
 *   - It describes the filesystem, and the filesystem is the only authority on
 *     it. The OS may reclaim the preview cache at any moment (see the header of
 *     `photo-cache.ts`), the user may clear app data, a `.part` may be
 *     orphaned. A persisted level can therefore LIE, and a tile rendering a
 *     `file://` URI whose file is gone shows a broken picture forever.
 *   - Write amplification. `persist` rewrites its whole serialised blob on every
 *     mutation, and a preview sweep changes several hundred levels in a row.
 *   - Render identity. A store bump reallocates the snapshot and re-renders
 *     every mounted tile; a sweep would do that hundreds of times. Here each
 *     photo has its own subscriber set, so a download re-renders exactly one
 *     tile.
 *
 * `use-reduce-motion.ts` is the shape this follows: a module-level store read
 * through `useSyncExternalStore`, one subscription per consumer, opened on
 * first use and kept for the app's lifetime.
 */

export type PhotoBytesState =
  /** The photo's place is known; its pixels are not on this phone. */
  | { level: 'index' }
  /** The preview is on disk (or, on web, reachable at this URL). */
  | { level: 'thumb'; uri: string }
  /** The full photo is on disk. Terminal. */
  | { level: 'full'; uri: string };

/**
 * One shared instance, so every unresolved photo reports the SAME object.
 *
 * `useSyncExternalStore` compares snapshots by identity: a fresh
 * `{ level: 'index' }` per call would make every tile believe it had changed on
 * every render and spin the screen in a loop.
 */
const INDEX_ONLY: PhotoBytesState = { level: 'index' };

const resolved = new Map<string, PhotoBytesState>();
const listeners = new Map<string, Set<() => void>>();

function keyOf(deviceId: string, photoId: number): string {
  return `${deviceId}:${photoId}`;
}

/**
 * Two stat calls, archive first: the full photo outranks the preview, and a
 * photo that has both should render as the terminal state.
 */
function probe(deviceId: string, photoId: number): PhotoBytesState {
  const full = getArchivedPhoto(deviceId, photoId);
  if (full !== null) {
    return { level: 'full', uri: full.uri };
  }
  const thumb = getCachedThumb(deviceId, photoId);
  if (thumb !== null) {
    return { level: 'thumb', uri: thumb.uri };
  }
  return INDEX_ONLY;
}

/**
 * What the phone holds for one photo, resolving from disk on first ask.
 *
 * The lazy probe is what lets a tile paint the right bytes on its FIRST frame
 * with no state round trip — the same trick `PhotosScreen` uses when it calls
 * `getCachedThumb` during render. It is two stat calls, a no-op on web, and it
 * happens once per photo per session because the answer is memoised.
 *
 * That memo is also why nothing here scans a directory on mount: a mount-time
 * sweep would delay the first paint, which is the one thing these stores exist
 * to protect. `reconcile` does the sweep, after the first frame is up.
 */
export function getBytes(deviceId: string, photoId: number): PhotoBytesState {
  const key = keyOf(deviceId, photoId);
  const known = resolved.get(key);
  if (known !== undefined) {
    return known;
  }
  const found = probe(deviceId, photoId);
  resolved.set(key, found);
  return found;
}

/**
 * What is already KNOWN about a photo, without touching the disk.
 *
 * The counterpart to `getBytes`, and the one the sync engine uses. `getBytes`
 * resolves on a miss, which is right for a tile — it must paint on its first
 * frame — and wrong for anything that walks the whole archive: the engine would
 * stat every photo it has not seen, several hundred of them, on the JS thread.
 *
 * Absence is not a lie here. `reconcile` publishes everything actually on disk
 * before the engine's first sweep step, so a miss after that genuinely means
 * "the phone does not hold this".
 */
export function peekBytes(deviceId: string, photoId: number): PhotoBytesState {
  return resolved.get(keyOf(deviceId, photoId)) ?? INDEX_ONLY;
}

export function subscribeBytes(
  deviceId: string,
  photoId: number,
  onChange: () => void,
): () => void {
  const key = keyOf(deviceId, photoId);
  let set = listeners.get(key);
  if (set === undefined) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(onChange);
  return () => {
    set.delete(onChange);
    if (set.size === 0) {
      listeners.delete(key);
    }
  };
}

function notify(key: string): void {
  listeners.get(key)?.forEach((listener) => {
    listener();
  });
}

/**
 * Record what a photo now holds.
 *
 * Called by the sync engine after every successful download — including on web,
 * where the cache stores nothing and the engine publishes the NETWORK url
 * instead. That is not a special case: it is the same degrade `PhotosScreen`
 * already performs, and it makes the web timeline work with no platform branch
 * anywhere in the UI.
 *
 * Reports the truth, downgrades included. The never-regress rule belongs to the
 * tile, which keeps showing pixels it has already painted; a store that lied
 * about what is on disk would make the sync engine re-skip a photo it no longer
 * has.
 */
export function publish(deviceId: string, photoId: number, next: PhotoBytesState): void {
  const key = keyOf(deviceId, photoId);
  const before = resolved.get(key);
  if (
    before !== undefined &&
    before.level === next.level &&
    (before.level === 'index' || before.uri === (next as { uri: string }).uri)
  ) {
    return;
  }
  resolved.set(key, next);
  notify(key);
}

/**
 * Reconcile the whole device against disk in one pass.
 *
 * Catches what the lazy probe cannot: bytes that vanished after they were
 * resolved (the OS reclaiming the cache mid-session) and bytes that arrived
 * without going through `publish`. Scheduled by the engine AFTER the first
 * commit, never during one — two directory listings are cheap but not free, and
 * the first frame is what this whole module exists to protect.
 */
export function reconcile(deviceId: string): void {
  // The listings already carry each file's uri, so nothing is re-opened here:
  // this pass is two directory reads, not two reads plus a stat per photo.
  const onDisk = new Map<number, PhotoBytesState>();
  for (const { id, uri } of listCachedThumbs(deviceId)) {
    onDisk.set(id, { level: 'thumb', uri });
  }
  // Archive second, so a photo held at both levels ends up reported as 'full'.
  for (const { id, uri } of listArchivedPhotos(deviceId)) {
    onDisk.set(id, { level: 'full', uri });
  }

  for (const [id, state] of onDisk) {
    publish(deviceId, id, state);
  }

  // Anything previously resolved as holding bytes that is no longer on disk.
  const prefix = `${deviceId}:`;
  for (const [key, state] of resolved) {
    if (!key.startsWith(prefix) || state.level === 'index') {
      continue;
    }
    const id = Number.parseInt(key.slice(prefix.length), 10);
    if (!onDisk.has(id)) {
      publish(deviceId, id, INDEX_ONLY);
    }
  }
}

/** Forget one device, after a counter reset or a removal. */
export function clearDevice(deviceId: string): void {
  const prefix = `${deviceId}:`;
  for (const key of [...resolved.keys()]) {
    if (key.startsWith(prefix)) {
      resolved.delete(key);
      notify(key);
    }
  }
}
