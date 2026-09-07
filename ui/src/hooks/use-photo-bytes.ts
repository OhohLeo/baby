import { useCallback, useSyncExternalStore } from 'react';
import * as photoBytes from '@/services/photo-bytes';

/**
 * Which bytes of one photo the phone holds.
 *
 * Subscribes PER PHOTO, which is the point: a preview sweep publishes several
 * hundred times, and a coarser subscription would re-render every mounted tile
 * on each of them. Here a download re-renders exactly the tile that changed.
 *
 * `getBytes` resolves from disk on the first call and memoises, so a tile paints
 * the right bytes on its very first frame without a state round trip — the same
 * synchronous probe `PhotosScreen` performs during render.
 */
export function usePhotoBytes(deviceId: string, photoId: number): photoBytes.PhotoBytesState {
  const subscribe = useCallback(
    (onChange: () => void) => photoBytes.subscribeBytes(deviceId, photoId, onChange),
    [deviceId, photoId],
  );
  const snapshot = useCallback(() => photoBytes.getBytes(deviceId, photoId), [deviceId, photoId]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
