import { Platform } from 'react-native';
import { BleManager, Device, State, Subscription } from 'react-native-ble-plx';
import { BLE_UUIDS, BLE_DEVICE_NAME_PREFIX, BLE_PAYLOAD_TOKENS } from '@/constants/ble';

let manager: BleManager | null = null;

export function isBleSupported(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

function getManager(): BleManager | null {
  if (!isBleSupported()) {
    return null;
  }
  if (!manager) {
    manager = new BleManager();
  }
  return manager;
}

export function initialize(): BleManager {
  const mgr = getManager();
  if (!mgr) {
    throw new Error('BLE is not available on this platform');
  }
  return mgr;
}

export function getState(): Promise<State> {
  const mgr = getManager();
  if (!mgr) {
    return Promise.resolve(State.Unsupported);
  }
  return mgr.state();
}

export async function startScan(onDeviceFound: (device: Device) => void): Promise<void> {
  const mgr = getManager();
  if (!mgr) {
    return;
  }
  mgr.startDeviceScan(null, null, (error, device) => {
    if (error) {
      console.error('BLE scan error:', error);
      return;
    }
    if (device?.name?.startsWith(BLE_DEVICE_NAME_PREFIX)) {
      onDeviceFound(device);
    }
  });
}

export function stopScan(): void {
  if (!manager) {
    return;
  }
  manager.stopDeviceScan();
}

export async function connect(deviceId: string): Promise<Device> {
  const mgr = initialize();
  const device = await mgr.connectToDevice(deviceId);
  await device.discoverAllServicesAndCharacteristics();
  return device;
}

export async function disconnect(deviceId: string): Promise<void> {
  const mgr = initialize();
  await mgr.cancelDeviceConnection(deviceId);
}

export async function sendCommand(deviceId: string, command: string): Promise<void> {
  const mgr = initialize();
  await mgr.writeCharacteristicWithResponseForDevice(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.COMMAND_CHARACTERISTIC,
    btoa(command),
  );
}

export function subscribeStatus(
  deviceId: string,
  callback: (payload: string) => void,
): Subscription {
  const mgr = initialize();
  return mgr.monitorCharacteristicForDevice(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.STATUS_CHARACTERISTIC,
    (error, characteristic) => {
      if (error) {
        console.error('BLE monitor error:', error);
        return;
      }
      if (characteristic?.value) {
        callback(atob(characteristic.value));
      }
    },
  );
}

export async function readFirmwareRevision(deviceId: string): Promise<string> {
  const mgr = initialize();
  const characteristic = await mgr.readCharacteristicForDevice(
    deviceId,
    BLE_UUIDS.DEVICE_INFO_SERVICE,
    BLE_UUIDS.FIRMWARE_REVISION_CHARACTERISTIC,
  );
  return characteristic.value ? atob(characteristic.value) : '';
}

export async function writePing(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_PAYLOAD_TOKENS.PING);
}

export function subscribeStatusTokens(
  deviceId: string,
  onToken: (token: string) => void,
): Subscription {
  return subscribeStatus(deviceId, (payload) => {
    if (payload === BLE_PAYLOAD_TOKENS.LINK_READY || payload === BLE_PAYLOAD_TOKENS.PONG) {
      onToken(payload);
    }
  });
}
