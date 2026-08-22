import { BLE_PAYLOAD_TOKENS } from '@/constants/ble';
import type { Device, DeviceTransport, ConnectionMode, ConnectionSwitchStep } from '@/types/device';
import { applyDeviceTransport, isWifiTransport } from '@/utils/device-transport';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';

/**
 * Device-side Wi-Fi association (`WIFI_READY:<ip>`). Latches `currentTransport`
 * so the manual Wi-Fi form can unmount. `mode` says which Wi-Fi shape was
 * reached — the app knows, because it asked for one specifically.
 *
 * `opts.omitTransport` defers that latch for a caller that wants to keep its
 * own UI mounted until host-side health succeeds.
 *
 * `wifiState: 'connected'` → green Wi-Fi glyph (device is on Wi-Fi).
 */
export function connectedDeviceUpdate(
  ip: string,
  mode: 'sta' | 'hotspot' = 'sta',
  opts?: { omitTransport?: boolean },
): Partial<Device> {
  const updates: Partial<Device> = {
    ip,
    connected: true,
    wifiState: 'connected',
  };
  if (!opts?.omitTransport) {
    updates.currentTransport = mode === 'hotspot' ? 'wifi_hotspot' : 'wifi_sta';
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

/** Clear Wi-Fi paint after a failed association. */
export function clearedProvisionedState(): Partial<Device> {
  return {
    ip: undefined,
    wifiState: 'disconnected',
    currentTransport: 'idle',
    httpRetrying: false,
  };
}

/**
 * The Wi-Fi link has gone away without the device ever reporting a transport
 * change — the firmware's own `WIFI_SURFACE_IDLE_TIMEOUT_MS` most likely
 * already dropped the radio and restored BLE advertising. Move the device
 * toward `'ble'` so `useDeviceBleSession` / `canProvisionWifi` treat it like
 * any other BLE-only device again, instead of leaving the UI pointed at a link
 * that can never be reached again.
 */
export function wifiLostUpdate(): Partial<Device> {
  return {
    ip: undefined,
    wifiState: 'disconnected',
    currentTransport: 'ble',
    httpRetrying: false,
    // Exclusive connection model: the device being back on BLE IS Bluetooth mode.
    // Callers decide whether an `connectionSwitch` failure marker goes with it
    // (a lost/failed Wi-Fi switch is surfaced; a completed Bluetooth switch clears it).
    connectionMode: 'bluetooth',
  };
}

/**
 * The device has (or is about to have) an active Wi-Fi transport — under the
 * exclusivity invariant that ALSO means the BLE side is gone (the firmware
 * tears BLE down on every Wi-Fi bring-up), so arriving on Wi-Fi clears the
 * stale BLE-connected paint in the same patch. Clears any in-flight
 * `connectionSwitch` — arriving resolves the switch that asked for it.
 *
 * `mode` says WHICH Wi-Fi mode was reached: the caller knows, because it asked
 * for one specifically. It is not inferable here — both modes look identical
 * from the app's side once HTTP answers.
 */
export function connectionModeWifiUpdate(mode: 'wifi_hotspot' | 'wifi_network'): Partial<Device> {
  return {
    connectionMode: mode,
    connectionSwitch: undefined,
    btState: 'disconnected',
    paired: false,
  };
}

/**
 * A failed connection switch, as a named patch. Every failure path goes through
 * this one factory so "how a failure is recorded" has a single definition — the
 * marker is what turns the connection modal's progress list into its failure
 * surface, with `step` naming the row that broke.
 *
 * The modal stays open on a failed switch to Wi-Fi and offers the remaining
 * routes there (retry the hotspot, or pick a network by hand), so no separate
 * "provisioning was requested" flag is needed: the failure marker itself is
 * the request that has not been satisfied yet.
 */
export function connectionSwitchFailedUpdate(
  target: ConnectionMode,
  step: ConnectionSwitchStep,
  reason?: 'permission' | 'wifi-off' | 'tethering-active',
): Partial<Device> {
  return { connectionSwitch: { target, state: 'failed', step, reason } };
}

/**
 * Hooks for `fetchHealth` / `fetchStatus` so ConnectionIcons can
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
 *
 * `ssid` is adopted when the device reports one: it is the only source for the
 * network row of a device the app did not itself provision (adopted on boot).
 */
export function statusSyncUpdate(status: {
  current_transport: DeviceTransport | 'ethernet_reserved';
  ssid?: string;
}): Partial<Device> {
  const updates: Partial<Device> = {};
  if (status.ssid) {
    updates.ssid = status.ssid;
  }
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
 * A `GET /status` answer proves the device is live on Wi-Fi ⇒ adopt it as the
 * Wi-Fi mode. Shared by the U8 boot-reconciliation probe (`connectDevice`) and
 * the STA switch confirm (`switchToWifiViaSta`) — the two places that must
 * agree on what "the device is now on Wi-Fi" means, since the mode gates
 * capture, preview and the whole Settings surface.
 */
export function adoptedAsWifiUpdate(status: {
  ip?: string;
  ssid?: string;
  current_transport: DeviceTransport | 'ethernet_reserved';
}): Partial<Device> {
  return {
    connected: true,
    ip: status.ip,
    ...statusSyncUpdate(status),
    ...connectionModeWifiUpdate('wifi_network'),
  };
}

/**
 * Can the manual Wi-Fi fallback still be driven for this device?
 *
 * Wi-Fi belongs to Wi-Fi mode alone, and pairing over BLE must never scan or
 * join anything on its own — so this is asked ONLY from inside the connection
 * modal, which a failed switch to Wi-Fi is what opens. It is a reachability
 * guard, not a trigger: provisioning is written over the live BLE link, and a
 * device already on Wi-Fi has nothing to provision. `'ble'` counts the same as
 * `'idle'` — both mean there is no Wi-Fi to speak of. A bring-up mid-flow may
 * already have a green/red glyph + IP with transport still idle until host
 * health succeeds.
 */
export function canProvisionWifi(device: Device): boolean {
  const transport = device.currentTransport ?? 'idle';
  return (
    !isWifiMode(connectionModeOf(device)) &&
    device.btState === 'connected' &&
    (transport === 'idle' || transport === 'ble')
  );
}

/**
 * `SWITCH:<kind>` targets (ble|wifi) → app-side connection mode.
 *
 * The wire has one `wifi` kind but the app has two Wi-Fi modes, and this maps
 * it to `wifi_network` with no ambiguity: `SWITCHING:`/`SWITCH_FAILED:` are only
 * ever emitted in response to `SWITCH:<kind>`, which is written by exactly one
 * caller — the household-network path. The hotspot path asks with `START_AP`
 * and the device answers over the provisioning tokens (`WIFI_READY:` /
 * `WIFI_FAILED`), never these.
 */
function connectionTargetOf(kind: string): ConnectionMode | null {
  if (kind === 'ble') {
    return 'bluetooth';
  }
  if (kind === 'wifi') {
    return 'wifi_network';
  }
  return null;
}

/**
 * Map a BLE Status token (`TRANSPORT:` / `SWITCHING:` /
 * `SWITCH_FAILED:`) onto Device field updates. `bluetoothSwitchInFlight`
 * tells it a Wi-Fi → Bluetooth switch the app started is still running.
 */
export function applyBleV2StatusToken(
  token: string,
  { bluetoothSwitchInFlight = false }: { bluetoothSwitchInFlight?: boolean } = {},
): Partial<Device> | null {
  const transportPrefix = `${BLE_PAYLOAD_TOKENS.TRANSPORT}:`;
  if (token.startsWith(transportPrefix)) {
    const kind = token.slice(transportPrefix.length);
    // Coexistence window: the device keeps its Wi-Fi transport up (and
    // reports it) until the app has subscribed on the new BLE link. A
    // `TRANSPORT:wifi_*` that lands on that link mid-switch — a STATUS
    // answered before the firmware finalised — describes the transport being
    // LEFT, not a change of heart; painting it would flip a device the user
    // just moved to Bluetooth back to Wi-Fi. `TRANSPORT:ble` is the
    // confirmation and always applies.
    if (bluetoothSwitchInFlight && kind !== 'ble') {
      return null;
    }
    const update = applyDeviceTransport(kind);
    // `TRANSPORT:ble` is the wire saying BLE is the active control channel, and
    // under the exclusivity invariant that IS Bluetooth mode (the same rule
    // `wifiLostUpdate` encodes). Stated here rather than in
    // `applyDeviceTransport`, which stays purely transport-shaped. This is the
    // path that corrects a stale mode for a device that came back on its own —
    // a long-press wake or a firmware switch revert, neither of which the app
    // initiated. `idle` is deliberately excluded: it is also the pre-connection
    // state, and claiming a mode from it would overwrite `'off'` for a device
    // that is merely advertising.
    return update !== null && kind === 'ble' ? { ...update, connectionMode: 'bluetooth' } : update;
  }
  // Connection-mode switch progress (exclusive-energy-modes). `SWITCHING:<kind>`
  // mirrors the in-flight state (blinking target glyph, disabled picker);
  // `SWITCH_FAILED:<kind>` surfaces the failure — the device reverts and
  // re-emits `TRANSPORT:<old_kind>` on its own.
  const switchFailedPrefix = `${BLE_PAYLOAD_TOKENS.SWITCH_FAILED}:`;
  if (token.startsWith(switchFailedPrefix)) {
    const target = connectionTargetOf(token.slice(switchFailedPrefix.length));
    // Through the shared factory, so a device-reported failure lands on the
    // modal's failure surface exactly like an app-side one. The device only
    // ever fails a switch it had accepted, so the failing step is the bring-up.
    return target ? connectionSwitchFailedUpdate(target, 'bringUp') : null;
  }
  const switchingPrefix = `${BLE_PAYLOAD_TOKENS.SWITCHING}:`;
  if (token.startsWith(switchingPrefix)) {
    const target = connectionTargetOf(token.slice(switchingPrefix.length));
    // The device acknowledged the request and is raising the radio — the write
    // step is behind us by definition.
    return target ? { connectionSwitch: { target, state: 'switching', step: 'bringUp' } } : null;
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
