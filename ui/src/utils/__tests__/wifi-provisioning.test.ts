import {
  applyBleV2StatusToken,
  clearedProvisionedState,
  connectedDeviceUpdate,
  deviceNeedsWifiProvisioning,
  statusSyncUpdate,
} from '@/utils/wifi-provisioning';
import type { Device } from '@/types/device';

describe('wifi-provisioning helpers', () => {
  it('connectedDeviceUpdate paints STA connected with IP', () => {
    expect(connectedDeviceUpdate('192.168.1.42', 'sta')).toEqual({
      ip: '192.168.1.42',
      wifiState: 'connected',
      connected: true,
      currentTransport: 'wifi_sta',
    });
  });

  it('connectedDeviceUpdate paints SoftAP as wifi_ap', () => {
    expect(connectedDeviceUpdate('192.168.4.1', 'ap')).toEqual({
      ip: '192.168.4.1',
      wifiState: 'connected',
      connected: true,
      currentTransport: 'wifi_ap',
    });
  });

  it('clearedProvisionedState drops false SoftAP paint so WifiSetup stays mounted', () => {
    expect(clearedProvisionedState()).toEqual({
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'idle',
    });
  });

  it('statusSyncUpdate maps HTTP status onto Device fields', () => {
    expect(
      statusSyncUpdate({
        provisioning_strategy: 'scan_first',
        current_transport: 'wifi_sta',
      }),
    ).toEqual({
      provisioningStrategy: 'scan_first',
      currentTransport: 'wifi_sta',
      wifiState: 'connected',
    });
  });

  it('statusSyncUpdate ignores ethernet_reserved transport', () => {
    expect(
      statusSyncUpdate({
        provisioning_strategy: 'rejoin_first',
        current_transport: 'ethernet_reserved',
      }),
    ).toEqual({
      provisioningStrategy: 'rejoin_first',
    });
  });

  it('deviceNeedsWifiProvisioning gates on idle transport or unknown+disconnected', () => {
    const base: Device = {
      id: 'd1',
      name: 'n',
      short: 'n',
      type: 't',
      icon: 'memory',
      transport: 'bluetooth',
      connected: true,
      btState: 'connected',
      wifiState: 'disconnected',
      paired: true,
    };
    expect(deviceNeedsWifiProvisioning({ ...base, currentTransport: 'idle' })).toBe(true);
    expect(deviceNeedsWifiProvisioning({ ...base, currentTransport: 'wifi_sta' })).toBe(false);
    expect(deviceNeedsWifiProvisioning(base)).toBe(true);
    expect(deviceNeedsWifiProvisioning({ ...base, wifiState: 'connected' })).toBe(false);
  });

  it('applyBleV2StatusToken maps TRANSPORT and PREF tokens', () => {
    expect(applyBleV2StatusToken('TRANSPORT:wifi_ap')).toEqual({
      currentTransport: 'wifi_ap',
      wifiState: 'connected',
    });
    expect(applyBleV2StatusToken('PREF:scan_first')).toEqual({
      provisioningStrategy: 'scan_first',
    });
    expect(applyBleV2StatusToken('PREF:bogus')).toBeNull();
    expect(applyBleV2StatusToken('PONG')).toBeNull();
  });
});
