import {
  applyBleV2StatusToken,
  autoRescanDelayMs,
  clearedProvisionedState,
  connectedDeviceUpdate,
  deviceNeedsWifiProvisioning,
  energyModeHighUpdate,
  softApLostUpdate,
  statusSyncUpdate,
  wifiReachabilityErrorUpdate,
  WIFI_AUTO_RESCAN_MAX,
} from '@/utils/wifi-provisioning';
import type { Device } from '@/types/device';

describe('wifi-provisioning helpers', () => {
  it('connectedDeviceUpdate paints STA green with IP + transport (WIFI_READY)', () => {
    expect(connectedDeviceUpdate('192.168.1.42', 'sta')).toEqual({
      ip: '192.168.1.42',
      wifiState: 'connected',
      connected: true,
      currentTransport: 'wifi_sta',
    });
  });

  it('connectedDeviceUpdate can omit SoftAP transport so credentials stay mounted', () => {
    expect(connectedDeviceUpdate('192.168.4.1', 'ap', { omitTransport: true })).toEqual({
      ip: '192.168.4.1',
      wifiState: 'connected',
      connected: true,
    });
  });

  it('connectedDeviceUpdate paints SoftAP with wifi_ap when transport is latched', () => {
    expect(connectedDeviceUpdate('192.168.4.1', 'ap')).toEqual({
      ip: '192.168.4.1',
      wifiState: 'connected',
      connected: true,
      currentTransport: 'wifi_ap',
    });
  });

  it('clearedProvisionedState drops association paint so WifiSetup stays mounted', () => {
    expect(clearedProvisionedState()).toEqual({
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'idle',
      httpRetrying: false,
    });
  });

  it('wifiReachabilityErrorUpdate paints red and clears retry spinner', () => {
    expect(wifiReachabilityErrorUpdate()).toEqual({
      wifiState: 'error',
      httpRetrying: false,
    });
  });

  it('softApLostUpdate moves the device back to BLE — which IS Low energy', () => {
    // exclusive-energy-modes: `energyMode: 'low'` rides along so every caller
    // (fallback edge, completed Low switch) flips the mode in the same patch
    // that drops the Wi-Fi paint. The `energySwitch` marker is deliberately
    // NOT included — callers decide (failure surfaced vs. switch completed).
    expect(softApLostUpdate()).toEqual({
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'ble',
      httpRetrying: false,
      apJoinState: undefined,
      energyMode: 'low',
    });
  });

  it('energyModeHighUpdate encodes "arriving in High implies BLE is gone"', () => {
    // Exclusivity invariant: one patch flips the mode, resolves any in-flight
    // switch, and drops the stale BLE-connected paint.
    expect(energyModeHighUpdate()).toEqual({
      energyMode: 'high',
      energySwitch: undefined,
      btState: 'disconnected',
      paired: false,
    });
  });

  it('statusSyncUpdate maps HTTP status onto Device fields (health already passed)', () => {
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

  it('statusSyncUpdate treats ble as not-on-Wi-Fi', () => {
    // Regression: the old "anything that is not idle/ethernet_reserved" test
    // painted wifiState green for a device that had just torn Wi-Fi down.
    expect(
      statusSyncUpdate({
        provisioning_strategy: 'rejoin_first',
        current_transport: 'ble',
      }),
    ).toEqual({
      provisioningStrategy: 'rejoin_first',
      currentTransport: 'ble',
      wifiState: 'disconnected',
    });
  });

  it('deviceNeedsWifiProvisioning gates on idle / unknown transport', () => {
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
    // A live BLE link with no Wi-Fi is exactly when the user needs to be able
    // to (re-)provision — `ble` must not lock WifiSetup out the way wifi_* does.
    expect(deviceNeedsWifiProvisioning({ ...base, currentTransport: 'ble' })).toBe(true);
    // SoftAP mid-flow: green glyph + IP but transport still idle → keep WifiSetup.
    expect(
      deviceNeedsWifiProvisioning({
        ...base,
        wifiState: 'connected',
        ip: '192.168.4.1',
        currentTransport: 'idle',
      }),
    ).toBe(true);
    // Reachability error on STA — setup unmounted.
    expect(
      deviceNeedsWifiProvisioning({
        ...base,
        wifiState: 'error',
        ip: '192.168.1.42',
        currentTransport: 'wifi_sta',
      }),
    ).toBe(false);
  });

  it('deviceNeedsWifiProvisioning is false for High devices whatever the transport says', () => {
    // High is HTTP-only and already on Wi-Fi by definition — provisioning
    // itself is what switches a device to High, so offering it there is
    // circular. Keyed on energy mode, not the legacy `transport` axis.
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
      energyMode: 'high',
    };
    expect(deviceNeedsWifiProvisioning({ ...base, currentTransport: 'idle' })).toBe(false);
    expect(deviceNeedsWifiProvisioning({ ...base, currentTransport: 'ble' })).toBe(false);
    // …and an explicit Low with a live BLE link still can be provisioned.
    expect(
      deviceNeedsWifiProvisioning({ ...base, energyMode: 'low', currentTransport: 'idle' }),
    ).toBe(true);
  });

  it('applyBleV2StatusToken maps TRANSPORT without painting wifiState green', () => {
    expect(applyBleV2StatusToken('TRANSPORT:wifi_ap')).toEqual({
      currentTransport: 'wifi_ap',
    });
    expect(applyBleV2StatusToken('PREF:scan_first')).toEqual({
      provisioningStrategy: 'scan_first',
    });
    expect(applyBleV2StatusToken('PREF:bogus')).toBeNull();
    expect(applyBleV2StatusToken('PONG')).toBeNull();
  });

  it.each([
    ['SWITCHING:wifi', { energySwitch: { target: 'high', state: 'switching' } }],
    ['SWITCHING:ble', { energySwitch: { target: 'low', state: 'switching' } }],
    ['SWITCH_FAILED:wifi', { energySwitch: { target: 'high', state: 'failed' } }],
    ['SWITCH_FAILED:ble', { energySwitch: { target: 'low', state: 'failed' } }],
  ] as const)('applyBleV2StatusToken maps %s onto energySwitch', (token, expected) => {
    expect(applyBleV2StatusToken(token)).toEqual(expected);
  });

  it.each(['SWITCHING:bogus', 'SWITCHING:', 'SWITCH_FAILED:bogus', 'SWITCH_FAILED:'])(
    'applyBleV2StatusToken drops the unknown-kind switch token %s',
    (token) => {
      expect(applyBleV2StatusToken(token)).toBeNull();
    },
  );

  it('autoRescanDelayMs backs off then caps', () => {
    expect(autoRescanDelayMs(1)).toBe(0);
    expect(autoRescanDelayMs(2)).toBe(2000);
    expect(autoRescanDelayMs(3)).toBe(5000);
    expect(autoRescanDelayMs(99)).toBe(5000);
    expect(WIFI_AUTO_RESCAN_MAX).toBe(2);
  });
});
