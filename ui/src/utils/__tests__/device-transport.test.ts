import { applyDeviceTransport } from '@/utils/device-transport';

describe('applyDeviceTransport', () => {
  it('maps wifi_* to currentTransport without painting wifiState connected', () => {
    expect(applyDeviceTransport('wifi_sta')).toEqual({
      currentTransport: 'wifi_sta',
    });
    expect(applyDeviceTransport('wifi_hotspot')).toEqual({
      currentTransport: 'wifi_hotspot',
    });
    expect(applyDeviceTransport('wifi_hotspot')).toEqual({
      currentTransport: 'wifi_hotspot',
    });
  });

  it('maps idle to disconnected wifiState', () => {
    expect(applyDeviceTransport('idle')).toEqual({
      currentTransport: 'idle',
      wifiState: 'disconnected',
    });
  });

  it('maps ble to its own transport with the Wi-Fi glyph cleared', () => {
    // Regression: `ble` used to fall through to `default: null`, so the token
    // was dropped and currentTransport stayed pinned at a stale wifi_* value.
    expect(applyDeviceTransport('ble')).toEqual({
      currentTransport: 'ble',
      wifiState: 'disconnected',
    });
  });

  it('returns null for reserved ethernet and unknown kinds', () => {
    expect(applyDeviceTransport('ethernet')).toBeNull();
    expect(applyDeviceTransport('ethernet_reserved')).toBeNull();
    expect(applyDeviceTransport('bogus')).toBeNull();
  });
});
