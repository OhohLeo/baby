import { Device } from '@/types/device';
import * as ble from '@/services/ble';
import { fetchHealth } from '@/services/http';
import type { Key } from '@/i18n/translations';
import type { NotifyPayload } from '@/types/notification';
import { httpRetryDeviceHooks } from '@/utils/wifi-provisioning';

type Translate = (key: Key, options?: Record<string, string | number>) => string;

type ConnectDeviceDeps = {
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
  connectionFailedMessage: string;
};

/**
 * Establish a link for a remembered device: BLE GATT pair for bluetooth
 * transport, HTTP health check for Wi-Fi. Updates `btState` through
 * connecting → connected | error so ConnectionIcons can reflect progress.
 */
export async function connectDevice(
  device: Device,
  { updateDevice, connectionFailedMessage }: ConnectDeviceDeps,
): Promise<void> {
  if (device.transport === 'wifi') {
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
