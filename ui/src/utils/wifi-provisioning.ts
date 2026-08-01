import { BLE_PAYLOAD_TOKENS } from '@/constants/ble';
import type { Device, DeviceTransport, ProvisioningStrategy } from '@/types/device';
import { applyDeviceTransport } from '@/utils/device-transport';

/** Device fields written only after host `fetchHealth` succeeds. */
export function connectedDeviceUpdate(ip: string, mode: 'sta' | 'ap'): Partial<Device> {
  return {
    ip,
    connected: true,
    ...applyDeviceTransport(mode === 'ap' ? 'wifi_ap' : 'wifi_sta')!,
  };
}

/** Clear false SoftAP/STA paint so WifiSetup stays mounted. */
export function clearedProvisionedState(): Partial<Device> {
  return {
    ip: undefined,
    ...applyDeviceTransport('idle')!,
  };
}

/** Merge HTTP /status into Device after a successful health check. */
export function statusSyncUpdate(status: {
  provisioning_strategy: ProvisioningStrategy;
  current_transport: DeviceTransport | 'ethernet_reserved';
}): Partial<Device> {
  const updates: Partial<Device> = {
    provisioningStrategy: status.provisioning_strategy,
  };
  const mapped = applyDeviceTransport(status.current_transport);
  if (mapped) {
    Object.assign(updates, mapped);
  }
  return updates;
}

/**
 * Show WifiSetup while BLE is up and the device reports idle (or transport
 * not yet queried and host wifiState is still disconnected).
 */
export function deviceNeedsWifiProvisioning(device: Device): boolean {
  return (
    device.transport === 'bluetooth' &&
    device.btState === 'connected' &&
    (device.currentTransport != null
      ? device.currentTransport === 'idle'
      : device.wifiState !== 'connected')
  );
}

/** Map a BLE Status token (`TRANSPORT:` / `PREF:`) onto Device field updates. */
export function applyBleV2StatusToken(token: string): Partial<Device> | null {
  const transportPrefix = `${BLE_PAYLOAD_TOKENS.TRANSPORT}:`;
  if (token.startsWith(transportPrefix)) {
    return applyDeviceTransport(token.slice(transportPrefix.length));
  }
  const prefPrefix = `${BLE_PAYLOAD_TOKENS.PREF}:`;
  if (token.startsWith(prefPrefix)) {
    const value = token.slice(prefPrefix.length);
    if (value === 'rejoin_first' || value === 'scan_first') {
      return { provisioningStrategy: value };
    }
  }
  return null;
}
