import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { zustandStorage } from '@/utils/mmkv';
import type { CameraSettingsReport } from '@/utils/camera-settings';

type CameraState = {
  byDeviceId: Record<string, CameraSettingsReport>;
  setSettings: (deviceId: string, settings: CameraSettingsReport) => void;
};

/**
 * Last-known camera settings, keyed by device.
 *
 * A CACHE for first paint, never the source of truth. The panel shows this
 * immediately on open so it is not a spinner, then replaces it with whatever
 * the device actually reports — which may differ, because the device clamps a
 * value the fitted sensor cannot reach, and because settings survive on the
 * device across app reinstalls.
 *
 * Keyed by device id for the same reason `photos-store` is: one phone drives
 * several devices, and they may have different sensors fitted and live in
 * rooms on different mains frequencies.
 *
 * Deliberately NOT on the `Device` type — that is live link state rebuilt by
 * `useDevices` on every scan, and these are persisted preferences.
 */
export const useCameraStore = create<CameraState>()(
  persist(
    (set) => ({
      byDeviceId: {},
      setSettings: (deviceId, settings) =>
        set((state) => ({ byDeviceId: { ...state.byDeviceId, [deviceId]: settings } })),
    }),
    {
      name: 'camera',
      storage: createJSONStorage(() => zustandStorage),
      partialize: (state) => ({ byDeviceId: state.byDeviceId }),
    },
  ),
);

/** Last-known settings for a device, or `undefined` if never read. */
export function selectCameraSettings(
  state: Pick<CameraState, 'byDeviceId'>,
  deviceId: string,
): CameraSettingsReport | undefined {
  return state.byDeviceId[deviceId];
}
