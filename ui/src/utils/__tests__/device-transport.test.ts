import { applyDeviceTransport } from '@/utils/device-transport';

describe('applyDeviceTransport', () => {
  it('maps wifi_sta / wifi_ap / wifi_hotspot to connected', () => {
    expect(applyDeviceTransport('wifi_sta')).toEqual({
      currentTransport: 'wifi_sta',
      wifiState: 'connected',
    });
    expect(applyDeviceTransport('wifi_ap')).toEqual({
      currentTransport: 'wifi_ap',
      wifiState: 'connected',
    });
    expect(applyDeviceTransport('wifi_hotspot')).toEqual({
      currentTransport: 'wifi_hotspot',
      wifiState: 'connected',
    });
  });

  it('maps idle to disconnected', () => {
    expect(applyDeviceTransport('idle')).toEqual({
      currentTransport: 'idle',
      wifiState: 'disconnected',
    });
  });

  it('returns null for reserved ethernet and unknown kinds', () => {
    expect(applyDeviceTransport('ethernet')).toBeNull();
    expect(applyDeviceTransport('ethernet_reserved')).toBeNull();
    expect(applyDeviceTransport('bogus')).toBeNull();
  });
});
