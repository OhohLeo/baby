import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { DeviceIndex, PhotoMeta } from '@/types/photo';
import * as photoBytes from '@/services/photo-bytes';
import { zustandStorage } from '@/utils/mmkv';
import { purgeDeviceArchive } from '@/utils/photo-archive';
import { purgeDeviceThumbs } from '@/utils/photo-cache';
import { isClockUtc } from '@/utils/clock';

/**
 * What the phone knows about each device's photo archive.
 *
 * The shape of the timeline, persisted, so switching to Bluetooth — or opening
 * the app with no link at all — still renders the whole archive rather than an
 * empty screen. Only the pixels differ between modes; the shape does not.
 *
 * Mirrors `photos-store.ts` in construction (`persist` + `partialize` + MMKV)
 * and extends its counter-reset defence, which matters more here: that store
 * guards one id per device, this one guards hundreds.
 */

type PhotoIndexState = {
  byDevice: Record<string, DeviceIndex>;
  mergeIndex: (deviceId: string, page: PhotoMeta[], latest: number, atMs: number) => void;
  notePhotoCaptured: (deviceId: string, id: number, atMs: number, takenAt?: number) => void;
  hideLocally: (deviceId: string, ids: readonly number[]) => void;
  unhideLocally: (deviceId: string, ids: readonly number[]) => void;
  clearDevice: (deviceId: string) => void;
};

const EMPTY: DeviceIndex = {
  photos: [],
  latest: 0,
  fetchedAt: 0,
  firstSeenTs: {},
  hiddenIds: [],
};

/**
 * Did the device's identifier namespace restart?
 *
 * Two independent detectors, because neither alone is sufficient:
 *
 *   - `latest` went BACKWARDS. The counter is monotonic within a device
 *     lifetime, so this is proof on its own. It is the same signal
 *     `photos-store` already watches, applied to the whole archive.
 *   - a known id came back with a DIFFERENT size. This catches what
 *     monotonicity cannot: a wipe followed by FEWER photos than before, where
 *     the counter never revisits a cached id and `latest` may look plausible.
 *     Today only `PHOTO_CACHE_MAX_AGE_MS` catches that, seven days late.
 */
function isCounterReset(prev: DeviceIndex, page: PhotoMeta[], latest: number): boolean {
  if (latest < prev.latest) {
    return true;
  }
  const known = new Map(prev.photos.map((photo) => [photo.id, photo.bytes]));
  return page.some((photo) => {
    const before = known.get(photo.id);
    // A previously unknown size (0, from a capture the app witnessed before the
    // index caught up) is not evidence of anything.
    return before !== undefined && before > 0 && photo.bytes > 0 && before !== photo.bytes;
  });
}

/** Union of what we had and what just arrived, id-descending, the page winning. */
function mergePhotos(prev: PhotoMeta[], page: PhotoMeta[]): PhotoMeta[] {
  const merged = new Map(prev.map((photo) => [photo.id, photo]));
  for (const photo of page) {
    merged.set(photo.id, photo);
  }
  return [...merged.values()].sort((a, b) => b.id - a.id);
}

/**
 * Date every id that has no date yet, leaving every existing one alone.
 *
 * "Leaving alone" is the whole contract of this function: re-dating on refresh
 * would stamp the entire archive with the day of the latest sync, every sync,
 * and the timeline would never show more than one day.
 */
function dateNewcomers(
  existing: Record<number, number>,
  photos: PhotoMeta[],
  atMs: number,
): Record<number, number> {
  let next: Record<number, number> | null = null;
  for (const photo of photos) {
    if (existing[photo.id] === undefined) {
      next ??= { ...existing };
      next[photo.id] = atMs;
    }
  }
  return next ?? existing;
}

export const usePhotoIndexStore = create<PhotoIndexState>()(
  persist(
    (set) => ({
      byDevice: {},

      mergeIndex: (deviceId, page, latest, atMs) =>
        set((state) => {
          const prev = state.byDevice[deviceId];

          if (prev !== undefined && isCounterReset(prev, page, latest)) {
            // Every stored byte for this device may now belong to a different
            // picture, and so may every date. Purge both stores and restart
            // from what just arrived — the alternative is an archive quietly
            // showing the wrong photo under the right name.
            purgeDeviceThumbs(deviceId);
            purgeDeviceArchive(deviceId);
            // And the in-memory map of what is on disk, or it would go on
            // reporting `file://` URIs for the files these two calls just
            // deleted — the tile would keep showing a photo that is gone, and
            // the engine would skip re-fetching it.
            photoBytes.clearDevice(deviceId);
            return {
              byDevice: {
                ...state.byDevice,
                [deviceId]: {
                  photos: [...page].sort((a, b) => b.id - a.id),
                  latest,
                  fetchedAt: atMs,
                  firstSeenTs: dateNewcomers({}, page, atMs),
                  hiddenIds: [],
                },
              },
            };
          }

          const base = prev ?? EMPTY;
          const photos = mergePhotos(base.photos, page);
          return {
            byDevice: {
              ...state.byDevice,
              [deviceId]: {
                photos,
                latest: Math.max(latest, base.latest),
                fetchedAt: atMs,
                firstSeenTs: dateNewcomers(base.firstSeenTs, photos, atMs),
                hiddenIds: base.hiddenIds,
              },
            },
          };
        }),

      notePhotoCaptured: (deviceId, id, atMs, takenAt) =>
        set((state) => {
          const base = state.byDevice[deviceId] ?? EMPTY;
          // The device's capture time (HTTP `CaptureResult.taken_at`), already
          // validated at the HTTP gate; checked again so nothing out of
          // contract can reach the persisted index.
          const dated = takenAt !== undefined && isClockUtc(takenAt) ? takenAt : undefined;
          const known = base.photos.find((photo) => photo.id === id);

          if (base.firstSeenTs[id] !== undefined) {
            // Already known — usually because the SSE `PHOTO:` announcement
            // beat the capture response. Never re-date the first sighting: a
            // duplicate token or a retried capture must not move it. But the
            // device's capture time is a fact about the photo, not a sighting,
            // so it is still written onto the record (keeping any known size).
            if (dated === undefined || known?.taken_at === dated) {
              return {};
            }
            return {
              byDevice: {
                ...state.byDevice,
                [deviceId]: {
                  ...base,
                  photos: mergePhotos(base.photos, [
                    { id, bytes: known?.bytes ?? 0, taken_at: dated },
                  ]),
                },
              },
            };
          }
          // Size unknown until the index catches up — the capture paths report
          // an id, not a size. `0` is honest and the index overwrites it.
          const photos = mergePhotos(base.photos, [
            dated === undefined
              ? { id, bytes: known?.bytes ?? 0 }
              : { id, bytes: known?.bytes ?? 0, taken_at: dated },
          ]);
          return {
            byDevice: {
              ...state.byDevice,
              [deviceId]: {
                ...base,
                photos,
                latest: Math.max(id, base.latest),
                firstSeenTs: { ...base.firstSeenTs, [id]: atMs },
              },
            },
          };
        }),

      hideLocally: (deviceId, ids) =>
        set((state) => {
          const base = state.byDevice[deviceId];
          if (base === undefined || ids.length === 0) {
            return {};
          }
          const hidden = new Set(base.hiddenIds);
          for (const id of ids) {
            hidden.add(id);
          }
          return {
            byDevice: { ...state.byDevice, [deviceId]: { ...base, hiddenIds: [...hidden] } },
          };
        }),

      unhideLocally: (deviceId, ids) =>
        set((state) => {
          const base = state.byDevice[deviceId];
          if (base === undefined || ids.length === 0) {
            return {};
          }
          const dropped = new Set(ids);
          return {
            byDevice: {
              ...state.byDevice,
              [deviceId]: {
                ...base,
                hiddenIds: base.hiddenIds.filter((id) => !dropped.has(id)),
              },
            },
          };
        }),

      clearDevice: (deviceId) =>
        set((state) => {
          if (state.byDevice[deviceId] === undefined) {
            return {};
          }
          const next = { ...state.byDevice };
          delete next[deviceId];
          return { byDevice: next };
        }),
    }),
    {
      name: 'photo-index',
      storage: createJSONStorage(() => zustandStorage),
      partialize: (state) => ({ byDevice: state.byDevice }),
    },
  ),
);

/**
 * The stored index for one device, or `undefined`.
 *
 * Returns the STORED OBJECT, never a derived array. zustand 5 drives
 * `useSyncExternalStore` directly and compares snapshots by identity, so a
 * selector that filtered or sorted here would allocate on every call and spin
 * the component in a render loop. Callers derive in a local `useMemo`.
 */
export function selectDeviceIndex(
  state: Pick<PhotoIndexState, 'byDevice'>,
  deviceId: string,
): DeviceIndex | undefined {
  return state.byDevice[deviceId];
}
