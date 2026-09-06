import type { Key } from '@/i18n/translations';
import { parsePhotoToken } from '@/utils/photos';
import { applyBleV2StatusToken } from '@/utils/wifi-provisioning';
import type { Device } from '@/types/device';
import type { NotificationKind } from '@/types/notification';

/**
 * What a device event does to the app, independent of which transport delivered
 * it.
 *
 * This is the "ONE notification-handling code path fed from BOTH transports"
 * that `core-affinity-split/ui_spec.md` §4.5d specified. It exists so the Wi-Fi
 * session and the Bluetooth session cannot drift on what a `PHOTO:` or a
 * `TRANSPORT:` means — and so the duplication gate has nothing to complain
 * about, since the two callers share this body rather than copying it.
 */
export type StatusEffectContext = {
  deviceId: string;
  /** Short name for the notification copy; falls back to the id. */
  deviceShort?: string;
  /** Suppresses the transport paint while a bluetooth switch is mid-flight. */
  bluetoothSwitchInFlight: boolean;
  setLatestPhotoId: (deviceId: string, id: number) => void;
  /**
   * Puts a witnessed capture straight into the photo library's index, dated to
   * now. Without it a photo taken by pressing the button on the camera would
   * not reach the timeline until the next index refresh — and would then be
   * dated to that refresh, because the device has no clock of its own.
   */
  notePhotoCaptured: (deviceId: string, id: number, atMs: number) => void;
  pushNotification: (kind: NotificationKind, title: string) => void;
  translate: (key: Key, params?: Record<string, string | number>) => string;
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
};

/**
 * Apply one raw status token. `raw` is the BLE notify payload, or the `token`
 * field of an SSE `status` event — byte-identical by contract, which is what
 * makes a single handler correct rather than merely convenient.
 */
export function handleStatusToken(raw: string, ctx: StatusEffectContext): void {
  const photoEvent = parsePhotoToken(raw);
  if (photoEvent?.kind === 'photo') {
    ctx.setLatestPhotoId(ctx.deviceId, photoEvent.id);
    ctx.notePhotoCaptured(ctx.deviceId, photoEvent.id, Date.now());
    ctx.pushNotification(
      'photo',
      ctx.translate('photos.notification', {
        name: ctx.deviceShort ?? ctx.deviceId,
        id: photoEvent.id,
      }),
    );
  } else if (photoEvent?.kind === 'failed') {
    // Deliberately not a Notification Center entry — same reasoning as a failed
    // bring-up: a repeating failure would bury the panel, and the screen already
    // shows the state.
    console.warn('handleStatusToken: PHOTO_FAILED', { deviceId: ctx.deviceId });
  }

  const mapped = applyBleV2StatusToken(raw, {
    bluetoothSwitchInFlight: ctx.bluetoothSwitchInFlight,
  });
  if (mapped) {
    ctx.updateDevice(ctx.deviceId, mapped);
  }
}

/**
 * The store and locale wiring both sessions need to build a
 * `StatusEffectContext`. A hook rather than a plain object so the selectors are
 * subscribed once per caller, and so neither session has to remember which three
 * stores an event can touch.
 */
export type StatusEffectDeps = Pick<
  StatusEffectContext,
  'setLatestPhotoId' | 'notePhotoCaptured' | 'pushNotification' | 'translate'
>;
