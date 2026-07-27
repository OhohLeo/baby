import React from 'react';
import type { Device } from '@/types/device';
import { useDeviceBleSession } from '@/hooks/useDeviceBleSession';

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
  useDeviceBleSession(device, updateDevice);
  return null;
};

export default DeviceBleSession;
