import { Device, Transport } from '@/types/device';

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
  return {
    id: raw.id,
    name: raw.name,
    short: raw.short ?? meta.short,
    type: raw.type ?? meta.type,
    icon: raw.icon ?? meta.icon,
    transport: raw.transport,
    connected: raw.connected ?? false,
    mac: raw.mac,
    btRssi: raw.btRssi ?? (raw.rssi !== undefined ? formatRssi(raw.rssi) : undefined),
    ssid: raw.ssid,
    ip: raw.ip,
    wifiRssi: raw.wifiRssi,
    linkSpeed: raw.linkSpeed,
    security: raw.security ?? 'WPA2-PSK',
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
    ssid: 'ESP32-Direct',
    ip: '192.168.4.1',
    wifiRssi: '—',
    linkSpeed: '72 Mbps',
    security: 'WPA2-PSK',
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
    ssid: '—',
    wifiRssi: '—',
    linkSpeed: '—',
    security: 'WPA2-PSK',
  });
}
