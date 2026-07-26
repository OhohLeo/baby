import { useEffect, useRef } from 'react';
import type { Device } from '@/types/device';
import * as ble from '@/services/ble';
import { useLocale } from '@/contexts/LocaleContext';
import { useNotificationsStore } from '@/stores/notifications-store';

type UpdateDevice = (deviceId: string, updates: Partial<Device>) => void;
type OnToast = (payload: { message: string; icon: string }) => void;

/**
 * Sleep state-machine wiring for the device tile (feature.md §2 / ui_spec §4).
 *
 * Active only while `device.btState === 'connected'`: subscribes to
 * `ble.subscribeGoingToSleep`, and on the pre-sleep token either flips
 * `btState → 'sleeping'` (toast + notification history panel + best-effort
 * teardown of the local BLE link) or — once already `'sleeping'` — is a no-op
 * (singleton — feature §5 open question). The effect re-runs on
 * `[deviceId, btState]`, so transitioning out of `'connected'` tears down the
 * subscription; the ref guard additionally handles a second notification racing
 * the state update.
 *
 * Teardown order mirrors `DevicesList.handleDisconnect`
 * (`DevicesList.tsx:37-64`): `updateDevice` first (drives the `useLogStreaming`
 * cleanup effect), best-effort STOP opcode, then `ble.disconnect`. The device
 * has already taken down the radio after `GOING_TO_SLEEP`, but `cancelDeviceConnection`
 * on a dead link is benign (see esp32 §8 risk note) and its bookkeeping is
 * required for the local GATT cache.
 */
export function useSleepStatus(
  device: Device | null,
  updateDevice: UpdateDevice,
  onToast: OnToast,
): void {
  const { t: translate } = useLocale();
  const pushNotification = useNotificationsStore((state) => state.push);

  const deviceId = device?.id ?? null;
  const btState = device?.btState ?? 'disconnected';

  // Ref-backed singleton guard so a second `GOING_TO_SLEEP` racing the React
  // state update (between the first emission and the re-render that swaps the
  // subscription out) is a no-op — only one toast + state transition per
  // session as the contract requires.
  const handledRef = useRef(false);

  useEffect(() => {
    handledRef.current = false;
    if (deviceId === null || btState !== 'connected') {
      return;
    }

    const subscription = ble.subscribeGoingToSleep(deviceId, () => {
      if (handledRef.current) {
        return;
      }
      handledRef.current = true;

      const message = translate('sleep.toast');
      updateDevice(deviceId, {
        btState: 'sleeping',
        connected: false,
        paired: false,
      });
      onToast({ message, icon: 'sleep' });
      pushNotification('sleeping', message);

      void (async () => {
        // Best-effort STOP — the device flushes for 200 ms then tears down the
        // radio, the local link state may already be down.
        try {
          await ble.stopLogStreaming(deviceId);
        } catch {
          // best-effort
        }
        try {
          await ble.disconnect(deviceId);
        } catch {
          // best-effort
        }
      })();
    });

    return () => {
      subscription.remove();
    };
  }, [deviceId, btState, translate, pushNotification, updateDevice, onToast]);
}
