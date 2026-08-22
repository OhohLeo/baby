import React from 'react';
import type { Device } from '@/types/device';
import { useDeviceBleSession } from '@/hooks/useDeviceBleSession';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';

type DeviceBleSessionProps = {
  device: Device;
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
};

/**
 * Mounts the BLE keep-alive + deep-sleep session for one remembered device.
 * Renders nothing — lives under `AppShell` so subscriptions stay alive for every
 * bluetooth device, not only the currently selected tile.
 */
const DeviceBleSession: React.FC<DeviceBleSessionProps> = ({ device, updateDevice }) => {
  // Exclusive connection model: no BLE session at all in Wi-Fi mode (the device
  // has no BLE stack up).
  useDeviceBleSession(isWifiMode(connectionModeOf(device)) ? null : device, updateDevice);
  return null;
};

export default DeviceBleSession;
