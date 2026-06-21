import { Device, ConnectionPhase, LinkState } from '@/types/device';
import * as ble from './ble';
import * as http from './http';
import * as networkBinding from './network-binding';
import { parseNotification } from '@/types/ble-payloads';
import { BLE_COMMANDS } from '@/constants/ble';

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

    await ble.sendCommand(device.id, command);

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Wi-Fi connection timeout'));
      }, 10000);

      ble.subscribeStatus(device.id, (payload) => {
        const notification = parseNotification(payload);
        if (!notification) return;

        if (notification.type === 'IP_READY') {
          clearTimeout(timeout);
          resolve();
        } else if (notification.type === 'ERROR_WIFI') {
          clearTimeout(timeout);
          reject(new Error('Wi-Fi connection failed'));
        }
      });
    });

    if (mode === 'AP') {
      await networkBinding.bindToNetwork('baby');
    }

    const healthOk = await http.fetchHealth();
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
