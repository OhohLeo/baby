import { BLE_PAYLOAD_TOKENS } from '@/constants/ble';
import type { Device, DeviceTransport, ProvisioningStrategy } from '@/types/device';
import { applyDeviceTransport, isWifiTransport } from '@/utils/device-transport';

/**
 * Device-side Wi-Fi association (`WIFI_READY:<ip>`).
 * - STA: also latches `currentTransport` so WifiSetup can unmount.
 * - SoftAP: omit transport (`omitTransport`) so SoftAP credentials stay mounted
 *   until host health succeeds (or the session ends).
 *
 * `wifiState: 'connected'` → green Wi-Fi glyph (device is on Wi-Fi).
 */
export function connectedDeviceUpdate(
  ip: string,
  mode: 'sta' | 'ap',
  opts?: { omitTransport?: boolean },
): Partial<Device> {
  const updates: Partial<Device> = {
    ip,
    connected: true,
    wifiState: 'connected',
  };
  if (!opts?.omitTransport) {
    updates.currentTransport = mode === 'ap' ? 'wifi_ap' : 'wifi_sta';
  }
  return updates;
}

/**
 * Host cannot reach the device over HTTP while the device remains associated
 * (`WIFI_READY` already painted green). Red Wi-Fi glyph; keep `ip` / transport.
 */
export function wifiReachabilityErrorUpdate(): Partial<Device> {
  return { wifiState: 'error', httpRetrying: false };
}

/** Clear SoftAP/STA paint so WifiSetup stays mounted (association failed). */
export function clearedProvisionedState(): Partial<Device> {
  return {
    ip: undefined,
    wifiState: 'disconnected',
    currentTransport: 'idle',
    httpRetrying: false,
  };
}

/**
 * The SoftAP has gone away without the device ever reporting a transport
 * change (`onNetworkLost` + re-join budget exhausted, or the `/status` poll
 * missing `SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES` in a row) — the
 * firmware's own `SOFTAP_IDLE_TIMEOUT_MS` most likely already dropped the AP
 * and restored BLE advertising. Move the device off `wifi_ap` toward `'ble'`
 * so `useSoftApJoin` releases the binding (its cleanup fires once
 * `currentTransport` leaves `'wifi_ap'`) and `useDeviceBleSession` /
 * `deviceNeedsWifiProvisioning` treat it like any other BLE-only device again,
 * instead of leaving the UI pointed at a `'manual join'` banner for an AP that
 * can never be joined again.
 */
export function softApLostUpdate(): Partial<Device> {
  return {
    ip: undefined,
    wifiState: 'disconnected',
    currentTransport: 'ble',
    httpRetrying: false,
    apJoinState: undefined,
  };
}

/**
 * Hooks for `fetchHealth` / `fetchStatus` / `putPrefs` so ConnectionIcons can
 * show a green spinner beside Wi-Fi while timeout retries are in flight.
 */
export function httpRetryDeviceHooks(
  deviceId: string,
  updateDevice: (id: string, patch: Partial<Device>) => void,
): { onRetry: () => void; onSettled: () => void } {
  return {
    onRetry: () => updateDevice(deviceId, { httpRetrying: true }),
    onSettled: () => updateDevice(deviceId, { httpRetrying: false }),
  };
}

/**
 * Merge HTTP /status into Device. Caller already passed health — restore a
 * green glyph if a prior reachability error left wifiState at `'error'`.
 */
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
  // Only an actual Wi-Fi kind paints the glyph green. The old
  // "anything that isn't idle/ethernet_reserved" test made `current_transport:
  // "ble"` — which means the device tore Wi-Fi DOWN — show a green Wi-Fi glyph.
  if (isWifiTransport(status.current_transport)) {
    updates.wifiState = 'connected';
  }
  return updates;
}

/**
 * Show WifiSetup while BLE is up and the device is not on Wi-Fi. SoftAP may
 * already have a green/red glyph + IP with transport still idle until host
 * health succeeds.
 *
 * `'ble'` counts the same as `'idle'`: both mean there is no Wi-Fi to speak of,
 * and a device sitting on a live BLE link is precisely the one the user needs
 * to be able to (re-)provision.
 */
export function deviceNeedsWifiProvisioning(device: Device): boolean {
  const transport = device.currentTransport ?? 'idle';
  return (
    device.transport === 'bluetooth' &&
    device.btState === 'connected' &&
    (transport === 'idle' || transport === 'ble')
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

/** Max automatic SCAN_WIFI attempts after WIFI_FAILED / connect timeout. */
export const WIFI_AUTO_RESCAN_MAX = 2;

/** Backoff before each auto-rescan (ms), indexed by failure count − 1. */
export const WIFI_AUTO_RESCAN_BACKOFF_MS = [0, 2000, 5000] as const;

export function autoRescanDelayMs(failureCount: number): number {
  const idx = Math.min(Math.max(failureCount - 1, 0), WIFI_AUTO_RESCAN_BACKOFF_MS.length - 1);
  return WIFI_AUTO_RESCAN_BACKOFF_MS[idx];
}
