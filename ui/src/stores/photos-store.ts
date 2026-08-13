import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { zustandStorage } from '@/utils/mmkv';

type PhotosState = {
  latestByDeviceId: Record<string, number>;
  setLatestPhotoId: (deviceId: string, id: number) => void;
};

export const usePhotosStore = create<PhotosState>()(
  persist(
    (set) => ({
      latestByDeviceId: {},
      setLatestPhotoId: (deviceId, id) =>
        set((state) => ({
          latestByDeviceId: { ...state.latestByDeviceId, [deviceId]: id },
        })),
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
