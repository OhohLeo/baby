import { Device, EnergyMode, Transport, ConnectionState } from '@/types/device';

/**
 * Resolved energy mode with the migration default applied (Wi-Fi-added ⇒
 * High, BLE-added ⇒ Low). `normalizeDevice` always populates `energyMode`,
 * but the field stays optional in the type — every predicate goes through
 * this single helper instead of re-deriving the default.
 */
export function energyModeOf(device: Pick<Device, 'energyMode' | 'transport'>): EnergyMode {
  return device.energyMode ?? (device.transport === 'wifi' ? 'high' : 'low');
}

/**
 * The ONE channel a device can be controlled over, keyed on energy mode
 * (exclusive-energy-modes) — High is HTTP-only, Low is BLE-only, never
 * "whichever link happens to be up". `null` means unreachable, which is what
 * gates the settings controls and their section labels.
 *
 * Note this is deliberately NOT the gate used by `EnergyModePicker`: switching
 * mode has to stay offered whenever ANY link is alive, since a stale mode is
 * exactly what the user would be trying to correct.
 */
export function controlChannelOf(
  device: Pick<Device, 'energyMode' | 'transport' | 'ip' | 'wifiState' | 'btState'>,
): 'http' | 'ble' | null {
  if (energyModeOf(device) === 'high') {
    return device.ip != null && device.wifiState === 'connected' ? 'http' : null;
  }
  return device.btState === 'connected' ? 'ble' : null;
}

export function formatRssi(rssi?: number | string): string {
  if (rssi === undefined || rssi === null || rssi === '') {
    return '—';
  }
  if (typeof rssi === 'string') {
    return rssi;
  }
  return `${rssi} dBm`.replace('-', '−');
}

export function inferDeviceMeta(name: string): { short: string; type: string; icon: string } {
  const lower = name.toLowerCase();
  if (lower.includes('audio') || lower.includes('aud')) {
    return { short: 'Audio Player', type: 'Audio Player', icon: 'graphic_eq' };
  }
  if (lower.includes('cam') || lower.includes('shutter')) {
    return { short: 'Camera Shutter', type: 'Camera Shutter', icon: 'shutter_speed' };
  }
  if (lower.includes('relay')) {
    return { short: 'Relay Module', type: 'Relay Module', icon: 'toggle_on' };
  }
  const short = name.replace(/^ESP32[-_\s]*/i, '').trim() || name;
  return { short, type: 'Generic ESP32', icon: 'memory' };
}

export function normalizeDevice(
  raw: Partial<Device> & Pick<Device, 'id' | 'name' | 'transport'>,
): Device {
  const meta = inferDeviceMeta(raw.name);
  const connected = raw.connected ?? false;
  const isBle = raw.transport === 'bluetooth';
  const btState: ConnectionState =
    raw.btState ?? (isBle ? (connected ? 'connected' : 'disconnected') : 'disconnected');
  const wifiState: ConnectionState =
    raw.wifiState ?? (isBle ? 'disconnected' : connected ? 'connected' : 'disconnected');
  return {
    id: raw.id,
    name: raw.name,
    short: raw.short ?? meta.short,
    type: raw.type ?? meta.type,
    icon: raw.icon ?? meta.icon,
    transport: raw.transport,
    connected,
    btState,
    wifiState,
    paired: raw.paired ?? false,
    // v2 transport / boot policy — must survive updateDevice → normalizeDevice
    // or Settings gating and the strategy picker snap back to defaults.
    currentTransport: raw.currentTransport,
    provisioningStrategy: raw.provisioningStrategy,
    // Exclusive energy mode — the migration default lives HERE so it covers
    // storage load, addDevice and every updateDevice in one place: Wi-Fi-added
    // devices are High from the start; BLE-added devices start Low.
    energyMode: energyModeOf(raw),
    // Same silent-drop rule as apJoinState below: an unlisted field vanishes
    // on the first updateDevice, and a dropped energySwitch would freeze the
    // switching blink / failure dialog logic with no error anywhere.
    energySwitch: raw.energySwitch,
    // Same rule, and the reason it is called out again: this function rebuilds
    // the Device field by field, so an unlisted field is silently DROPPED. Leave
    // apJoinState out and the entire SoftAP-join UI (spinner, re-join notice,
    // manual fallback) is invisible with no error anywhere.
    apJoinState: raw.apJoinState,
    mac: raw.mac,
    btRssi: raw.btRssi ?? (raw.rssi !== undefined ? formatRssi(raw.rssi) : undefined),
    ip: raw.ip,
    httpRetrying: raw.httpRetrying,
  };
}

export function createDeviceFromBle(id: string, name: string, mac: string, rssi?: number): Device {
  const meta = inferDeviceMeta(name);
  return normalizeDevice({
    id,
    name,
    short: meta.short,
    type: meta.type,
    icon: meta.icon,
    transport: 'bluetooth' as Transport,
    connected: false,
    mac,
    btRssi: formatRssi(rssi),
    // `ip` is intentionally left undefined here (feature: Smart Wi-Fi
    // configuration over BLE). The real IP is learned from the
    // `WIFI_READY:<ip>` notification via `WifiSetup.onReady` →
    // `updateDevice({ ip, ... })`; hardcoding `192.168.4.1` lied for AP
    // devices that obtained a different lease and for Station devices that
    // obtained a router-assigned IP.
  });
}

export function createDeviceFromWifi(id: string, name: string, host: string, ip?: string): Device {
  const meta = inferDeviceMeta(name);
  return normalizeDevice({
    id,
    name: name || host,
    short: meta.short,
    type: meta.type,
    icon: meta.icon,
    transport: 'wifi' as Transport,
    connected: false,
    ip: ip ?? host,
  });
}
