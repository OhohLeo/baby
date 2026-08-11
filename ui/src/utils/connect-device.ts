import { Device } from '@/types/device';
import * as ble from '@/services/ble';
import { fetchHealth, fetchStatus } from '@/services/http';
import { BOOT_STATUS_PROBE_TIMEOUT_MS } from '@/constants/ble';
import type { Key } from '@/i18n/translations';
import type { NotifyPayload } from '@/types/notification';
import { energyModeOf } from '@/utils/device-helpers';
import {
  energyModeHighUpdate,
  httpRetryDeviceHooks,
  statusSyncUpdate,
} from '@/utils/wifi-provisioning';

type Translate = (key: Key, options?: Record<string, string | number>) => string;

type ConnectDeviceDeps = {
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
  connectionFailedMessage: string;
};

/**
 * Establish a link for a remembered device, keyed on its ENERGY MODE
 * (exclusive-energy-modes): High → HTTP health check (the only channel that
 * exists in High), Low → BLE GATT pair. Updates `btState`/`wifiState` through
 * connecting → connected | error so ConnectionIcons can reflect progress.
 *
 * Boot reconciliation (U8): when the BLE pair fails for a Low device — and no
 * mode switch is in flight — the device may have woken into High via boot
 * rejoin (stored home-Wi-Fi credentials win over Low across a reboot). One
 * short `GET /status` probe against the default host answers that: on success
 * the device is adopted as High; on failure the original BLE error stands.
 */
export async function connectDevice(
  device: Device,
  { updateDevice, connectionFailedMessage }: ConnectDeviceDeps,
): Promise<void> {
  if (energyModeOf(device) === 'high') {
    updateDevice(device.id, { wifiState: 'connecting', connected: false });
    const target = device.ip ? `http://${device.ip}` : undefined;
    const ok = await fetchHealth(target, httpRetryDeviceHooks(device.id, updateDevice));
    if (!ok) {
      // Mirror the BLE failure path: a device whose health check just failed
      // must not keep reporting `connected`, or DevicesList goes on offering
      // Disconnect for a link that is gone.
      updateDevice(device.id, { connected: false, wifiState: 'error' });
      throw new Error(connectionFailedMessage);
    }
    updateDevice(device.id, { connected: true, wifiState: 'connected' });
    return;
  }

  updateDevice(device.id, {
    btState: 'connecting',
    connected: false,
    paired: false,
  });

  try {
    await ble.pairDevice(device.id);
    updateDevice(device.id, {
      paired: true,
      connected: true,
      btState: 'connected',
    });
  } catch (err) {
    // U8 — skipped while an energy switch is in flight: during a High→Low
    // switch the HTTP surface answering would be the OLD transport, and
    // adopting it as High would fight the switch in progress.
    if (device.energySwitch === undefined) {
      const status = await fetchStatus(undefined, {
        timeoutMs: BOOT_STATUS_PROBE_TIMEOUT_MS,
        retryDelaysMs: [],
      }).catch(() => null);
      if (status !== null) {
        updateDevice(device.id, {
          connected: true,
          ip: status.ip,
          ...statusSyncUpdate(status),
          ...energyModeHighUpdate(),
        });
        return;
      }
    }
    updateDevice(device.id, {
      paired: false,
      connected: false,
      btState: 'error',
    });
    throw err;
  }
}

type NotifyConnectDeps = {
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
  onNotify: (payload: NotifyPayload) => void;
  translate: Translate;
};

/** Connect and surface the result via the notification center. */
export function connectDeviceWithSnackbar(
  device: Device,
  { updateDevice, onNotify, translate }: NotifyConnectDeps,
): void {
  const connectionFailed = translate('devicesSheet.connectionFailed');
  void (async () => {
    try {
      await connectDevice(device, {
        updateDevice,
        connectionFailedMessage: connectionFailed,
      });
      onNotify({
        kind: 'connected',
        message: translate('devicesSheet.connectedMessage', { name: device.short }),
      });
    } catch (err) {
      console.warn('Device connect failed', err);
      const message = err instanceof Error ? err.message : connectionFailed;
      onNotify({
        kind: 'connection_failed',
        message: translate('devicesSheet.connectionFailedMessage', { message }),
      });
    }
  })();
}
