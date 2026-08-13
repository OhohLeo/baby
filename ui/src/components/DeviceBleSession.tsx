import React from 'react';
import type { Device } from '@/types/device';
import { useDeviceBleSession } from '@/hooks/useDeviceBleSession';
import { useSoftApJoin } from '@/hooks/useSoftApJoin';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';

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
 * `useSoftApJoin` is here rather than in the connection modal deliberately: navigating to
 * Photos unmounts `SettingsScreen`, and releasing the bound network in that
 * cleanup would kill the AP route just as the user arrives at the screen that
 * needs it. Anything that must reach the device over HTTP while tearing the AP
 * down has to run before the hook's `releaseLocalNetwork()` — after the unbind
 * there is no route.
 */
const DeviceBleSession: React.FC<DeviceBleSessionProps> = ({ device, updateDevice }) => {
  // Exclusive connection model: no BLE session at all in Wi-Fi mode (the device
  // has no BLE stack up). Gated HERE, not by unmounting this component in
  // AppShell — `useSoftApJoin` must survive Wi-Fi mode, because its effect cleanup
  // releases the SoftAP network binding that Wi-Fi-via-hotspot depends on.
  useDeviceBleSession(isWifiMode(connectionModeOf(device)) ? null : device, updateDevice);
  useSoftApJoin(device, updateDevice);
  return null;
};

export default DeviceBleSession;
