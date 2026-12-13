import React from 'react';
import { useBatterySession } from '@/hooks/use-battery-session';
import type { Device } from '@/types/device';
import { useDeviceBleSession } from '@/hooks/useDeviceBleSession';
import { useDeviceEvents } from '@/hooks/use-device-events';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';

type DeviceSessionProps = {
  device: Device;
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
};

/**
 * Mounts the device session for one remembered device, on whichever transport it
 * is on. Renders nothing — lives under `AppShell` so subscriptions stay alive for
 * every device, not only the currently selected tile.
 *
 * Two hooks rather than one because the transports genuinely differ in what a
 * SESSION is: Bluetooth needs a PING heartbeat and a disconnect verdict, Wi-Fi
 * needs neither (the device heartbeats on its own event stream). What they share
 * is what an event MEANS, and that lives in `utils/status-effects`.
 */
const DeviceSession: React.FC<DeviceSessionProps> = ({ device, updateDevice }) => {
  // Exclusive connection model: no BLE session at all in Wi-Fi mode (the device
  // has no BLE stack up), and no event stream in Bluetooth mode (no HTTP server).
  const onWifi = isWifiMode(connectionModeOf(device));
  useDeviceBleSession(onWifi ? null : device, updateDevice);
  useDeviceEvents(device, updateDevice);
  useBatterySession(device);
  return null;
};

export default DeviceSession;
