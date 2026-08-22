import { Device, ConnectionMode, Transport, ConnectionState } from '@/types/device';

/**
 * Resolved connection mode, with the migration default applied (Wi-Fi-added ⇒
 * `wifi_network`, BLE-added ⇒ `bluetooth`). `normalizeDevice` always populates
 * `connectionMode`, but the field stays optional in the type — every predicate
 * goes through this single helper instead of re-deriving the default.
 *
 * ALSO THE STORAGE MIGRATION. Devices persist to AsyncStorage (`@devices`), so
 * records written before this feature carry the old two-mode vocabulary. Both
 * the pre-rename `'low'`/`'high'` and the intermediate `'wifi'` are remapped
 * here rather than in a one-shot migration step, because `normalizeDevice` is
 * the single choke point every load, add and update already passes through.
 *
 * A legacy Wi-Fi record splits on the transport the device last reported:
 * `wifi_ap` was the hotspot, anything else the household network. When there is
 * nothing to split on, `wifi_network` wins — it is the only Wi-Fi mode every
 * platform can actually reach.
 */
export function connectionModeOf(
  device: Pick<Device, 'connectionMode' | 'transport' | 'currentTransport'>,
): ConnectionMode {
  const stored = device.connectionMode as ConnectionMode | LegacyConnectionMode | undefined;
  if (
    stored === 'off' ||
    stored === 'bluetooth' ||
    stored === 'wifi_direct' ||
    stored === 'wifi_network'
  ) {
    return stored;
  }
  if (stored === 'low') {
    return 'bluetooth';
  }
  if (stored === 'high' || stored === 'wifi') {
    return device.currentTransport === 'wifi_ap' ? 'wifi_direct' : 'wifi_network';
  }
  return device.transport === 'wifi' ? 'wifi_network' : 'bluetooth';
}

/** Values `connectionModeOf` still accepts off disk but never writes back. */
type LegacyConnectionMode = 'low' | 'high' | 'wifi';

/**
 * Is this mode one of the two Wi-Fi modes?
 *
 * Most consumers only care "Wi-Fi or Bluetooth" — the direct/network
 * distinction matters to the switch orchestration, the connection-details
 * readout and the picker, and nowhere else. Spelling the union out at every
 * call site is how a third Wi-Fi shape would later get missed in half of them.
 */
export function isWifiMode(mode: ConnectionMode): boolean {
  return mode === 'wifi_direct' || mode === 'wifi_network';
}

/**
 * Is any link to the device alive right now?
 *
 * Deliberately an OR across both radios rather than the mode-keyed channel:
 * switching mode has to stay offered whenever ANY link is up, since a stale
 * mode is exactly what the user would be trying to correct. Shared by the
 * connection picker's edit gate and the Settings connection-details section so the
 * control and the readout can never disagree about being connected.
 */
export function isDeviceReachable(device: Pick<Device, 'ip' | 'wifiState' | 'btState'>): boolean {
  return device.btState === 'connected' || (device.ip != null && device.wifiState === 'connected');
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
    // v2 transport — must survive updateDevice → normalizeDevice or the
    // connection-details section and the SoftAP join lose track of the link.
    currentTransport: raw.currentTransport,
    // Exclusive connection mode — the migration default lives HERE so it covers
    // storage load, addDevice and every updateDevice in one place: Wi-Fi-added
    // devices are on Wi-Fi from the start; BLE-added devices start on Bluetooth.
    connectionMode: connectionModeOf(raw),
    // Same silent-drop rule as apJoinState below: an unlisted field vanishes
    // on the first updateDevice, and a dropped connectionSwitch would freeze the
    // switching blink / failure dialog logic with no error anywhere.
    connectionSwitch: raw.connectionSwitch,
    // Same rule, and the reason it is called out again: this function rebuilds
    // the Device field by field, so an unlisted field is silently DROPPED. Leave
    // apJoinState out and the entire SoftAP-join UI (spinner, re-join notice,
    // manual fallback) is invisible with no error anywhere.
    apJoinState: raw.apJoinState,
    mac: raw.mac,
    btRssi: raw.btRssi ?? (raw.rssi !== undefined ? formatRssi(raw.rssi) : undefined),
    ip: raw.ip,
    // Same rule once more: drop this and the network row of the
    // connection-details section empties on the first updateDevice.
    ssid: raw.ssid,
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
    // `WIFI_READY:<ip>` notification via `WifiManualForm` →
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
