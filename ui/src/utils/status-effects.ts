import { BLE_PAYLOAD_TOKENS } from '@/constants/ble';
import { parseBatteryToken, type BatteryStatus } from '@/utils/battery-status';
import type { Key } from '@/i18n/translations';
import { parseClockToken } from '@/utils/clock';
import { parsePhotoToken } from '@/utils/photos';
import { parseStatusToken } from '@/utils/status-token';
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
  acceptBatterySnapshot: (deviceId: string, snapshot: BatteryStatus) => boolean;
  /** Short name for the notification copy; falls back to the id. */
  deviceShort?: string;
  /** Suppresses the transport paint while a bluetooth switch is mid-flight. */
  bluetoothSwitchInFlight: boolean;
  setLatestPhotoId: (deviceId: string, id: number) => void;
  /**
   * Puts a witnessed capture straight into the photo library's index, first
   * seen now. Without it a photo taken by pressing the button on the camera
   * would not reach the timeline until the next index refresh — and would then
   * be dated to that refresh, because `PHOTO:<id>` carries no capture time.
   */
  notePhotoCaptured: (deviceId: string, id: number, atMs: number) => void;
  /**
   * Puts the announced photo at the head of the fetch queue.
   *
   * Recording the id is not enough: without this the photo sits at its place in
   * the sweep, and if the queue has already run dry it is not fetched at all —
   * nothing else restarts the engine. The photo a user just took is the one
   * they are waiting to see, so it goes first.
   *
   * Safe on every transport. In Bluetooth mode the engine cannot run at all, so
   * the id simply waits in the queue and is served first when Wi-Fi returns —
   * which is exactly the wanted behaviour, and issues no request meanwhile.
   */
  requestPhotoPriority: (id: number) => void;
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
  const battery = parseBatteryToken(raw);
  if (battery !== null) {
    ctx.acceptBatterySnapshot(ctx.deviceId, battery);
    return;
  }
  const photoEvent = parsePhotoToken(raw);
  if (photoEvent?.kind === 'photo') {
    ctx.setLatestPhotoId(ctx.deviceId, photoEvent.id);
    ctx.notePhotoCaptured(ctx.deviceId, photoEvent.id, Date.now());
    ctx.requestPhotoPriority(photoEvent.id);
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

  // The device clock — the echo of a set, or the reply to a read. Device state,
  // not an event: no notification, nothing touched beside the device record.
  // A malformed token is dropped rather than painting half a clock.
  if (parseStatusToken(raw).token === BLE_PAYLOAD_TOKENS.CLOCK) {
    const clock = parseClockToken(raw);
    if (clock) {
      ctx.updateDevice(ctx.deviceId, { clock });
    } else {
      console.warn('handleStatusToken: malformed CLOCK token', { deviceId: ctx.deviceId, raw });
    }
    return;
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
  | 'acceptBatterySnapshot'
  | 'setLatestPhotoId'
  | 'notePhotoCaptured'
  | 'requestPhotoPriority'
  | 'pushNotification'
  | 'translate'
>;
