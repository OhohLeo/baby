import { BleManager, Device, State, Subscription } from 'react-native-ble-plx';
import { BLE_UUIDS, BLE_DEVICE_NAME_PREFIX } from '@/constants/ble';

let manager: BleManager | null = null;

export function initialize(): BleManager {
  if (!manager) {
    manager = new BleManager();
  }
  return manager;
}

export function getState(): Promise<State> {
  const mgr = initialize();
  return mgr.state();
}

export async function startScan(onDeviceFound: (device: Device) => void): Promise<void> {
  const mgr = initialize();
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
  const mgr = initialize();
  mgr.stopDeviceScan();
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
    command,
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
        callback(characteristic.value);
      }
    },
  );
}
