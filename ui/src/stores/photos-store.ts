import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { zustandStorage } from '@/utils/mmkv';
import { purgeDeviceThumbs } from '@/utils/photo-cache';

type PhotosState = {
  latestByDeviceId: Record<string, number>;
  setLatestPhotoId: (deviceId: string, id: number) => void;
};

export const usePhotosStore = create<PhotosState>()(
  persist(
    (set) => ({
      latestByDeviceId: {},
      setLatestPhotoId: (deviceId, id) =>
        set((state) => {
          // Identifiers are per-photo, never reused and never overwritten —
          // but only WITHIN one device lifetime. Erase NVS or swap the SD card
          // and the counter restarts, so `/photos/0` becomes a different
          // picture and every cached thumb for this device may now be wrong.
          //
          // The counter is monotonic within a lifetime, so an id that does not
          // advance IS the reset signal. Catching it here rather than in the
          // screen covers both capture paths at their single choke point: the
          // BLE `PHOTO:<id>` token (recorded by the session hook) and the
          // `POST /capture` response. Costs no contract change and no extra
          // request. No-op on web, which has no app-managed cache.
          const previous = state.latestByDeviceId[deviceId];
          if (previous !== undefined && id <= previous) {
            purgeDeviceThumbs(deviceId);
          }
          return { latestByDeviceId: { ...state.latestByDeviceId, [deviceId]: id } };
        }),
    }),
    {
      name: 'photos',
      storage: createJSONStorage(() => zustandStorage),
      partialize: (state) => ({ latestByDeviceId: state.latestByDeviceId }),
    },
  ),
);

/** Latest known photo id for a device, or `undefined` if none yet. */
export function selectLatestPhotoId(
  state: Pick<PhotosState, 'latestByDeviceId'>,
  deviceId: string,
): number | undefined {
  return state.latestByDeviceId[deviceId];
}
