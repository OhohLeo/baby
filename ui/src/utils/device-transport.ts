/**
 * Maps a BLE TRANSPORT:<kind> / HTTP current_transport value onto Device fields.
 * ethernet_reserved is ignored (never produced by v2 firmware).
 *
 * Does NOT paint wifiState green for wifi_* — that comes from WIFI_READY (or a
 * successful host health path). idle clears the Wi-Fi glyph.
 */
export function applyDeviceTransport(kind: string): Partial<{
  currentTransport: 'wifi_sta' | 'wifi_ap' | 'wifi_hotspot' | 'idle';
  wifiState: 'disconnected';
}> | null {
  switch (kind) {
    case 'wifi_sta':
    case 'wifi_ap':
    case 'wifi_hotspot':
      return { currentTransport: kind };
    case 'idle':
      return { currentTransport: 'idle', wifiState: 'disconnected' };
    default:
      return null;
  }
}
