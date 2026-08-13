import type { DeviceTransport } from '@/types/device';

/** True for the transport kinds where the device is actually on Wi-Fi. */
export function isWifiTransport(kind: string): boolean {
  return kind === 'wifi_sta' || kind === 'wifi_ap' || kind === 'wifi_hotspot';
}

/**
 * Maps a BLE TRANSPORT:<kind> / HTTP current_transport value onto Device fields.
 * ethernet_reserved is ignored (never produced by v2 firmware).
 *
 * Does NOT paint wifiState green for wifi_* — that comes from WIFI_READY (or a
 * successful host health path). `idle` and `ble` clear the Wi-Fi glyph: both
 * mean the device is not on Wi-Fi, and `ble` additionally means it tore Wi-Fi
 * down on purpose.
 */
export function applyDeviceTransport(kind: string): Partial<{
  currentTransport: DeviceTransport;
  wifiState: 'disconnected';
}> | null {
  switch (kind) {
    case 'wifi_sta':
    case 'wifi_ap':
    case 'wifi_hotspot':
      return { currentTransport: kind };
    case 'ble':
      // Emitted whenever BLE becomes the active control channel (SWITCH:ble
      // LINK_READY, or the first-activity Idle → BleActive promotion). Falling
      // through to `default: null` here dropped the token entirely, so
      // currentTransport stayed pinned at a stale 'wifi_sta' forever.
      return { currentTransport: 'ble', wifiState: 'disconnected' };
    case 'idle':
      return { currentTransport: 'idle', wifiState: 'disconnected' };
    default:
      return null;
  }
}
