import React from 'react';
import type { Device } from '@/types/device';
import { useDeviceBleSession } from '@/hooks/useDeviceBleSession';
import { useSoftApJoin } from '@/hooks/useSoftApJoin';

type DeviceBleSessionProps = {
  device: Device;
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
};

/**
 * Mounts the BLE keep-alive + deep-sleep session for one remembered device, and
 * the SoftAP join session that goes with it. Renders nothing — lives under
 * `AppShell` so subscriptions stay alive for every bluetooth device, not only the
 * currently selected tile.
 *
 * `useSoftApJoin` is here rather than in `WifiSetup` deliberately: navigating to
 * Photos unmounts `SettingsScreen`, and releasing the bound network in that
 * cleanup would kill the AP route just as the user arrives at the screen that
 * needs it. Anything that must reach the device over HTTP while tearing the AP
 * down has to run before the hook's `releaseLocalNetwork()` — after the unbind
 * there is no route.
 */
const DeviceBleSession: React.FC<DeviceBleSessionProps> = ({ device, updateDevice }) => {
  useDeviceBleSession(device, updateDevice);
  useSoftApJoin(device, updateDevice);
  return null;
};

export default DeviceBleSession;
