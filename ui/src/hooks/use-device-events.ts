import { useEffect, useRef } from 'react';
import { clientFor } from '@/services/baby-control-client';
import { handleStatusToken } from '@/utils/status-effects';
import { useStatusEffectDeps } from '@/hooks/use-status-effect-deps';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import type { Device } from '@/types/device';

/**
 * The Wi-Fi half of the always-mounted device session.
 *
 * `useDeviceBleSession` owns everything about a BLUETOOTH LINK — the PING
 * heartbeat, the disconnect subscription, the sleep-versus-drop verdict — none of
 * which has a Wi-Fi analogue: there is no HTTP `PING`, and the device's own
 * `status` heartbeat is the liveness signal instead. So the two sessions stay
 * separate, and what they share is the meaning of an event, via
 * `handleStatusToken`.
 *
 * Before this hook, moving a device onto Wi-Fi silently stopped every
 * notification the app had: no photo announcements, no transport changes, no
 * log lines. The events existed; there was simply nowhere for them to arrive.
 */
export function useDeviceEvents(
  device: Device | null,
  updateDevice: (deviceId: string, updates: Partial<Device>) => void,
): void {
  const deps = useStatusEffectDeps();

  const deviceId = device?.id ?? null;
  const deviceIp = device?.ip ?? null;
  const onWifi = device !== null && isWifiMode(connectionModeOf(device));

  // Everything the handler needs but the SUBSCRIPTION does not. Keeping these
  // out of the effect's dependencies is what stops a device rename — or any
  // event that patches the device — from cycling the network connection.
  const handlerRef = useRef({ device, updateDevice, deps });
  useEffect(() => {
    handlerRef.current = { device, updateDevice, deps };
  });

  useEffect(() => {
    if (deviceId === null || deviceIp === null || !onWifi) {
      return;
    }
    const off = clientFor({ id: deviceId, ip: deviceIp, onWifi }).on('status', (raw) => {
      const { device: current, updateDevice: update, deps: effects } = handlerRef.current;
      handleStatusToken(raw, {
        deviceId,
        deviceShort: current?.short,
        // A Wi-Fi listener is never the one mid-bluetooth-switch: the moment the
        // switch succeeds the device closes this stream. Treating it as not in
        // flight is what lets the final `TRANSPORT:ble` paint the new transport
        // rather than being suppressed.
        bluetoothSwitchInFlight: false,
        ...effects,
        updateDevice: update,
      });
    });
    return off;
  }, [deviceId, deviceIp, onWifi]);
}
