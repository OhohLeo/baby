/**
 * Maps a BLE TRANSPORT:<kind> / HTTP current_transport value onto Device fields.
 * ethernet_reserved is ignored (never produced by v2 firmware).
 */
export function applyDeviceTransport(kind: string): {
  currentTransport: 'wifi_sta' | 'wifi_ap' | 'wifi_hotspot' | 'idle';
  wifiState: 'connected' | 'disconnected';
} | null {
  switch (kind) {
    case 'wifi_sta':
    case 'wifi_ap':
    case 'wifi_hotspot':
      return { currentTransport: kind, wifiState: 'connected' };
    case 'idle':
      return { currentTransport: 'idle', wifiState: 'disconnected' };
    default:
      return null;
  }
}
