import { useBatteryStore } from '@/stores/battery-store';
import { useMemo } from 'react';
import { useLocale } from '@/contexts/LocaleContext';
import { useNotificationsStore } from '@/stores/notifications-store';
import * as photoSync from '@/services/photo-sync';
import { usePhotoIndexStore } from '@/stores/photo-index-store';
import { usePhotosStore } from '@/stores/photos-store';
import type { StatusEffectDeps } from '@/utils/status-effects';

/**
 * What a device event can reach: the latest-photo store, the photo library's
 * index and its fetch queue, the Notification Center, and the translator.
 *
 * Shared by the Bluetooth session and the Wi-Fi event session so neither has to
 * restate which stores an event touches — and so adding a fourth later is one
 * edit rather than two that can drift.
 */
export function useStatusEffectDeps(): StatusEffectDeps {
  const { t: translate } = useLocale();
  const acceptBatterySnapshot = useBatteryStore((state) => state.acceptSnapshot);
  const pushNotification = useNotificationsStore((state) => state.push);
  const setLatestPhotoId = usePhotosStore((state) => state.setLatestPhotoId);
  const notePhotoCaptured = usePhotoIndexStore((state) => state.notePhotoCaptured);
  // Memoised because callers put this in an effect dependency array. A fresh
  // object every render makes such an effect re-run every render — and when the
  // effect owns a network subscription, that is a teardown and reconnect per
  // render, self-sustaining through any event that patches the device.
  return useMemo(
    () => ({
      translate,
      acceptBatterySnapshot,
      pushNotification,
      setLatestPhotoId,
      notePhotoCaptured,
      // A module function, not a hook value: it is stable for the app's
      // lifetime, so it costs the memo nothing and cannot cycle the effects
      // that depend on this object.
      requestPhotoPriority: photoSync.requestPriority,
    }),
    [translate, acceptBatterySnapshot, pushNotification, setLatestPhotoId, notePhotoCaptured],
  );
}
