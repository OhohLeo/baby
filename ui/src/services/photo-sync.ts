import {
  PHOTO_INDEX_PAGE_SIZE,
  PHOTO_SYNC_BACKOFF_MS,
  PHOTO_SYNC_GAP_MS,
  PHOTO_SYNC_MAX_ATTEMPTS,
  PHOTO_THUMB_TIMEOUT_MS,
  SYNC_FULL_PHOTOS,
} from '@/constants/photos';
import { fetchPhotoIndex } from '@/services/http';
import * as photoBytes from '@/services/photo-bytes';
import { usePhotoIndexStore } from '@/stores/photo-index-store';
import { archivePhoto } from '@/utils/photo-archive';
import { cacheThumb } from '@/utils/photo-cache';
import { PHOTO_PREVIEW_TIMEOUT_MS, photoUrl } from '@/utils/photos';

/**
 * The background filler: one serial queue that walks the device's archive onto
 * the phone and never asks for the same object twice.
 *
 * A MODULE SINGLETON, not a hook and not a zustand store. The queue, the
 * in-flight request and the backoff are mutable and none of them is renderable;
 * a store would notify subscribers hundreds of times per sweep for values no
 * component reads, and a hook's state would die with its owner — but this must
 * outlive the library screen, which is the whole point of filling in the
 * background. `use-reduce-motion.ts` is the shape: a module store read through
 * `useSyncExternalStore`, with the renderable part kept deliberately small.
 *
 * THE CONSTRAINT THAT GOVERNS EVERYTHING HERE: the device serves ONE connection
 * at a time from `WebServer::handleClient` on `loopTask`, and its bounded wait
 * for an in-progress preview stalls every other TCP request while it runs (see
 * `PhotosScreen.tsx`). So: never two requests in flight, a gap between them,
 * and `hold()` around anything the user asked for.
 */

type Phase = 'idle' | 'index' | 'previews' | 'fulls';

export type SyncProgress = {
  /** Photos the device says it holds. */
  total: number;
  withThumb: number;
  withFull: number;
  phase: Phase;
  paused: boolean;
  /** A request is in flight right now. */
  syncing: boolean;
};

export type SyncSession = {
  deviceId: string;
  /** `http://<ip>`, or `null` when the device is not reachable over HTTP. */
  baseUrl: string | null;
  /**
   * Whether the engine may issue HTTP at all: Wi-Fi mode, with an address.
   * In Bluetooth mode this is FALSE and no request is ever made — an acceptance
   * criterion, not a nicety, since the HTTP surface is down while BLE is up.
   */
  runnable: boolean;
};

const IDLE: SyncProgress = {
  total: 0,
  withThumb: 0,
  withFull: 0,
  phase: 'idle',
  paused: false,
  syncing: false,
};

let session: SyncSession | null = null;
let appActive = true;
let userPaused = false;
/** Depth of `hold()` calls. Non-zero means something the user asked for is busy. */
let held = 0;

let running = false;
let inFlight: AbortController | null = null;
let indexSyncedFor: string | null = null;
let consecutiveFailures = 0;
let attempts = new Map<number, number>();
let visible: number[] = [];
let priority: number[] = [];

let progress: SyncProgress = IDLE;
const listeners = new Set<() => void>();

/** Injectable so tests do not have to burn real time on the pacing gap. */
let sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Progress readout. The ONLY renderable part, and the only thing notified.
// ---------------------------------------------------------------------------

export function subscribeProgress(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export function getProgress(): SyncProgress {
  return progress;
}

/**
 * Recompute the readout and notify only if something a component renders
 * actually changed.
 *
 * Identity matters: `useSyncExternalStore` compares snapshots by reference, so
 * a fresh object per call would re-render the header on every queue step —
 * several hundred times per sweep, for a line of text that did not change.
 */
function publishProgress(next: Partial<SyncProgress>): void {
  const merged = { ...progress, ...next };
  if (
    merged.total === progress.total &&
    merged.withThumb === progress.withThumb &&
    merged.withFull === progress.withFull &&
    merged.phase === progress.phase &&
    merged.paused === progress.paused &&
    merged.syncing === progress.syncing
  ) {
    return;
  }
  progress = merged;
  listeners.forEach((listener) => {
    listener();
  });
}

function countLevels(deviceId: string): { total: number; withThumb: number; withFull: number } {
  const index = usePhotoIndexStore.getState().byDevice[deviceId];
  if (index === undefined) {
    return { total: 0, withThumb: 0, withFull: 0 };
  }
  const hidden = new Set(index.hiddenIds);
  let total = 0;
  let withThumb = 0;
  let withFull = 0;
  for (const photo of index.photos) {
    if (hidden.has(photo.id)) {
      continue;
    }
    total += 1;
    const level = photoBytes.getBytes(deviceId, photo.id).level;
    if (level === 'full') {
      withFull += 1;
      withThumb += 1;
    } else if (level === 'thumb') {
      withThumb += 1;
    }
  }
  return { total, withThumb, withFull };
}

// ---------------------------------------------------------------------------
// Inputs. All of these are plain function calls from components — never a
// setState, so scrolling and mode changes cost zero renders.
// ---------------------------------------------------------------------------

export function setSession(next: SyncSession | null): void {
  const changed =
    session?.deviceId !== next?.deviceId ||
    session?.baseUrl !== next?.baseUrl ||
    session?.runnable !== next?.runnable;
  if (!changed) {
    return;
  }
  if (next === null || next.deviceId !== session?.deviceId) {
    // A different device is a different archive: drop per-session bookkeeping,
    // but never the bytes on disk, which are what makes a resume free.
    attempts = new Map();
    priority = [];
    visible = [];
    indexSyncedFor = null;
  }
  session = next;
  publishProgress(next === null ? IDLE : countLevels(next.deviceId));
  kick();
}

export function setAppActive(active: boolean): void {
  appActive = active;
  kick();
}

export function setUserPaused(paused: boolean): void {
  userPaused = paused;
  publishProgress({ paused });
  kick();
}

/**
 * Silence the engine while something the user asked for is in flight.
 *
 * The device takes one visitor at a time and may sit in its own bounded wait
 * before answering, so a capture issued mid-sweep queues behind a photo. Five
 * lines, and a whole class of "the shutter took four seconds" complaints.
 */
export function hold(): () => void {
  held += 1;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    held -= 1;
    kick();
  };
}

/** The ids currently on screen. Called from `onViewableItemsChanged`. */
export function setVisible(ids: readonly number[]): void {
  visible = [...ids];
}

/** Put one photo at the head of the queue — the viewer opening it, typically. */
export function requestPriority(id: number): void {
  priority = [id, ...priority.filter((other) => other !== id)];
  attempts.delete(id);
  kick();
}

/** Re-run the index phase now, then carry on. Bound to the header's link affordance. */
export function forceSync(): void {
  indexSyncedFor = null;
  attempts = new Map();
  consecutiveFailures = 0;
  kick();
}

// ---------------------------------------------------------------------------
// The loop.
// ---------------------------------------------------------------------------

function canRun(): boolean {
  return (
    session !== null &&
    session.runnable &&
    session.baseUrl !== null &&
    appActive &&
    !userPaused &&
    held === 0
  );
}

type Work = { kind: 'index' } | { kind: 'preview'; id: number } | { kind: 'full'; id: number };

function nextWork(deviceId: string): Work | null {
  if (indexSyncedFor !== deviceId) {
    return { kind: 'index' };
  }

  const index = usePhotoIndexStore.getState().byDevice[deviceId];
  if (index === undefined) {
    return null;
  }
  const hidden = new Set(index.hiddenIds);
  const parked = (id: number) => (attempts.get(id) ?? 0) >= PHOTO_SYNC_MAX_ATTEMPTS;
  const levelOf = (id: number) => photoBytes.getBytes(deviceId, id).level;
  const known = new Set(index.photos.map((photo) => photo.id));

  // 1. Anything the user is looking at RIGHT NOW, in the order asked.
  for (const id of priority) {
    if (!known.has(id) || hidden.has(id) || parked(id)) {
      continue;
    }
    const level = levelOf(id);
    if (level === 'index') {
      return { kind: 'preview', id };
    }
    if (level === 'thumb') {
      return { kind: 'full', id };
    }
  }

  // 2. Previews for what is on screen — this is what makes scrolling feel
  //    instant, and it costs one pass over a list of at most a few dozen ids.
  for (const id of visible) {
    if (known.has(id) && !hidden.has(id) && !parked(id) && levelOf(id) === 'index') {
      return { kind: 'preview', id };
    }
  }

  // 3. Previews for the rest, newest first. Coverage of the whole archive beats
  //    fidelity of the top of it, so no full photo starts while any preview is
  //    missing.
  for (const photo of index.photos) {
    if (!hidden.has(photo.id) && !parked(photo.id) && levelOf(photo.id) === 'index') {
      return { kind: 'preview', id: photo.id };
    }
  }

  if (!SYNC_FULL_PHOTOS) {
    return null;
  }

  // 4. Full photos, newest first.
  for (const photo of index.photos) {
    if (!hidden.has(photo.id) && !parked(photo.id) && levelOf(photo.id) === 'thumb') {
      return { kind: 'full', id: photo.id };
    }
  }

  return null;
}

async function syncIndex(deviceId: string, baseUrl: string): Promise<boolean> {
  const before = usePhotoIndexStore.getState().byDevice[deviceId];
  const merge = usePhotoIndexStore.getState().mergeIndex;

  // Refresh first: cheap, and it is what a returning user actually wants.
  const head = await fetchPhotoIndex(
    baseUrl,
    before === undefined ? { limit: PHOTO_INDEX_PAGE_SIZE } : { after: before.latest },
    { timeoutsMs: [PHOTO_THUMB_TIMEOUT_MS], retryDelaysMs: [] },
  );
  merge(deviceId, head.photos, head.latest, Date.now());

  // Then walk backwards through whatever the phone has never seen. Bounded by
  // the page shrinking, not by a page count: a device that keeps answering
  // full pages has more to give.
  let cursor = lowestKnown(deviceId);
  let guard = 0;
  while (cursor !== null && cursor > 0 && guard < 100) {
    guard += 1;
    if (!canRun()) {
      return false;
    }
    const page = await fetchPhotoIndex(
      baseUrl,
      { before: cursor, limit: PHOTO_INDEX_PAGE_SIZE },
      { timeoutsMs: [PHOTO_THUMB_TIMEOUT_MS], retryDelaysMs: [] },
    );
    if (page.photos.length === 0) {
      break;
    }
    merge(deviceId, page.photos, page.latest, Date.now());
    const next = lowestKnown(deviceId);
    if (next === null || next >= cursor) {
      // The device is not advancing the cursor. Stop rather than spin.
      break;
    }
    cursor = next;
    await sleep(PHOTO_SYNC_GAP_MS);
  }

  indexSyncedFor = deviceId;
  // The lazy per-photo probe cannot see bytes that arrived without going
  // through `publish` — a previous session's downloads, most of all. One sweep
  // here, after the index exists and after the first frame is long up.
  photoBytes.reconcile(deviceId);
  return true;
}

function lowestKnown(deviceId: string): number | null {
  const index = usePhotoIndexStore.getState().byDevice[deviceId];
  if (index === undefined || index.photos.length === 0) {
    return null;
  }
  return index.photos[index.photos.length - 1]!.id;
}

async function fetchBytes(deviceId: string, baseUrl: string, work: Work): Promise<boolean> {
  if (work.kind === 'index') {
    return syncIndex(deviceId, baseUrl);
  }

  const controller = new AbortController();
  inFlight = controller;
  const tier = work.kind === 'preview' ? 'thumb' : 'full';
  const url = photoUrl(baseUrl, work.id, tier);
  const timeout = setTimeout(
    () => controller.abort(),
    work.kind === 'preview' ? PHOTO_THUMB_TIMEOUT_MS : PHOTO_PREVIEW_TIMEOUT_MS,
  );

  try {
    if (work.kind === 'preview') {
      const result = await cacheThumb(deviceId, work.id, url, controller.signal);
      if (result === null) {
        // The cache could not store it. On web that is EVERY time and is not a
        // failure: publish the network URL, which is exactly the degrade
        // `PhotosScreen` performs, and the timeline needs no platform branch.
        photoBytes.publish(deviceId, work.id, { level: 'thumb', uri: url });
        return true;
      }
      photoBytes.publish(deviceId, work.id, { level: 'thumb', uri: result.uri });
      return true;
    }

    const stored = await archivePhoto(deviceId, work.id, url, controller.signal);
    if (stored === null) {
      return false;
    }
    photoBytes.publish(deviceId, work.id, { level: 'full', uri: stored.uri });
    return true;
  } finally {
    clearTimeout(timeout);
    inFlight = null;
  }
}

function noteOutcome(work: Work, ok: boolean): void {
  if (work.kind === 'index') {
    consecutiveFailures = ok ? 0 : consecutiveFailures + 1;
    return;
  }
  if (ok) {
    consecutiveFailures = 0;
    attempts.delete(work.id);
    priority = priority.filter((id) => id !== work.id);
    return;
  }
  consecutiveFailures += 1;
  attempts.set(work.id, (attempts.get(work.id) ?? 0) + 1);
}

function backoffMs(): number {
  if (consecutiveFailures === 0) {
    return PHOTO_SYNC_GAP_MS;
  }
  const rung = Math.min(consecutiveFailures - 1, PHOTO_SYNC_BACKOFF_MS.length - 1);
  return PHOTO_SYNC_BACKOFF_MS[rung]!;
}

async function loop(): Promise<void> {
  if (running) {
    return;
  }
  running = true;
  try {
    while (canRun()) {
      const current = session;
      if (current === null || current.baseUrl === null) {
        break;
      }
      const work = nextWork(current.deviceId);
      if (work === null) {
        publishProgress({
          ...countLevels(current.deviceId),
          phase: 'idle',
          syncing: false,
        });
        break;
      }

      publishProgress({
        ...countLevels(current.deviceId),
        phase: work.kind === 'index' ? 'index' : work.kind === 'preview' ? 'previews' : 'fulls',
        syncing: true,
      });

      let ok = false;
      try {
        ok = await fetchBytes(current.deviceId, current.baseUrl, work);
      } catch (err) {
        console.warn('[photo-sync] step failed', err);
      }
      noteOutcome(work, ok);

      publishProgress({ ...countLevels(current.deviceId), syncing: false });
      await sleep(backoffMs());
    }
  } finally {
    running = false;
    publishProgress({ syncing: false });
  }
}

function kick(): void {
  if (canRun() && !running) {
    void loop();
  }
}

// ---------------------------------------------------------------------------
// Test seam. Not exported from anywhere a screen can reach.
// ---------------------------------------------------------------------------

export const __testing = {
  reset(): void {
    session = null;
    appActive = true;
    userPaused = false;
    held = 0;
    running = false;
    inFlight?.abort();
    inFlight = null;
    indexSyncedFor = null;
    consecutiveFailures = 0;
    attempts = new Map();
    visible = [];
    priority = [];
    progress = IDLE;
    listeners.clear();
    sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  },
  /** Replace the pacing gap so a test does not spend real seconds on backoff. */
  setSleep(fn: (ms: number) => Promise<void>): void {
    sleep = fn;
  },
  isRunning(): boolean {
    return running;
  },
};
