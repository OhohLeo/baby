import { Device, ConnectionPhase, LinkState } from '@/types/device';
import * as ble from './ble';
import * as http from './http';
import * as networkBinding from './network-binding';
import { parseNotification } from '@/types/ble-payloads';
import { BLE_COMMANDS, SOFTAP_SSID, SOFTAP_PASSWORD } from '@/constants/ble';

export type ConnectionCallback = (phase: ConnectionPhase, error?: string) => void;

export async function connect(
  device: Device,
  mode: 'STA' | 'AP' | 'HOTSPOT',
  ssid?: string,
  password?: string,
  onPhaseChange: ConnectionCallback = () => {},
): Promise<void> {
  let linkState: LinkState = {
    deviceId: device.id,
    phase: 'idle',
  };

  try {
    linkState.phase = 'detecting';
    onPhaseChange('detecting');

    await ble.connect(device.id);

    linkState.phase = 'wifi';
    onPhaseChange('wifi');

    let command: string;
    if (mode === 'STA' && ssid && password) {
      command = BLE_COMMANDS.PROV(ssid, password);
    } else if (mode === 'AP') {
      command = BLE_COMMANDS.START_SOFTAP;
    } else if (mode === 'HOTSPOT' && ssid && password) {
      command = BLE_COMMANDS.HOTSPOT(ssid, password);
    } else {
      throw new Error('Invalid connection mode or missing credentials');
    }

    // Build the wait-for-IP_READY promise and subscribe to status BEFORE sending the
    // command, so a notification that arrives immediately (e.g. instant SoftAP) is not
    // missed. The monitor is torn down in `finally` to avoid leaking subscriptions.
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let onIpReady: (ip: string) => void = () => {};
    let onError: (err: Error) => void = () => {};
    const ipReady = new Promise<string>((resolve, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Wi-Fi connection timeout')), 10000);
      onIpReady = resolve;
      onError = reject;
    });

    const subscription = ble.subscribeStatus(device.id, (payload) => {
      const notification = parseNotification(payload);
      if (!notification) return;

      if (notification.type === 'IP_READY') {
        onIpReady(notification.ip);
      } else if (notification.type === 'ERROR_WIFI') {
        onError(new Error('Wi-Fi connection failed'));
      }
    });

    let deviceIp: string;
    try {
      await ble.sendCommand(device.id, command);
      deviceIp = await ipReady;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      subscription.remove();
    }

    if (mode === 'AP') {
      await networkBinding.bindToNetwork(SOFTAP_SSID, SOFTAP_PASSWORD);
    }

    const healthOk = await http.fetchHealth(`http://${deviceIp!}`);
    if (!healthOk) {
      throw new Error('Health check failed');
    }

    linkState.phase = 'done';
    onPhaseChange('done');

    linkState.phase = 'idle';
  } catch (error) {
    linkState.phase = 'error';
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    onPhaseChange('error', errorMessage);
    throw error;
  }
}

export async function disconnect(deviceId: string): Promise<void> {
  await networkBinding.unbindFromNetwork();
  await ble.sendCommand(deviceId, BLE_COMMANDS.TRANSFER_COMPLETE);
  await ble.disconnect(deviceId);
}
