import {
  connectionModeOf,
  isDeviceReachable,
  isWifiMode,
  normalizeDevice,
} from '@/utils/device-helpers';

describe('normalizeDevice', () => {
  it('preserves v2 currentTransport and the associated ssid across updates', () => {
    const device = normalizeDevice({
      id: 'd1',
      name: 'baby',
      transport: 'bluetooth',
      currentTransport: 'idle',
      ssid: 'home-net',
      btState: 'connected',
      wifiState: 'disconnected',
      paired: true,
      connected: true,
    });
    expect(device.currentTransport).toBe('idle');
    // Dropped here, the network row of the Settings connection-details section
    // empties on the first updateDevice.
    expect(device.ssid).toBe('home-net');
  });

  // normalizeDevice rebuilds the Device field by field, so an unlisted field is
  // silently dropped — no type error, no runtime error. Omitting apJoinState makes
  // the entire SoftAP-join UI (spinner, re-join notice, manual fallback) invisible.
  it.each(['joining', 'joined', 'rejoining', 'manual', 'unsupported'] as const)(
    'preserves apJoinState=%s across updates',
    (apJoinState) => {
      const device = normalizeDevice({
        id: 'd1',
        name: 'baby',
        transport: 'bluetooth',
        currentTransport: 'wifi_ap',
        apJoinState,
      });
      expect(device.apJoinState).toBe(apJoinState);
    },
  );

  // The migration default lives in normalizeDevice so it covers storage load,
  // addDevice and every updateDevice in one place.
  it.each([
    ['bluetooth', 'bluetooth'],
    ['wifi', 'wifi_network'],
  ] as const)(
    'always emits connectionMode: a %s-added device defaults to %s',
    (transport, mode) => {
      const device = normalizeDevice({ id: 'd1', name: 'baby', transport });
      expect(device.connectionMode).toBe(mode);
    },
  );

  it('preserves an explicit connectionMode over the transport default', () => {
    // A BLE-added device that switched to Wi-Fi must not snap back to 'bluetooth' on
    // the next updateDevice pass.
    const device = normalizeDevice({
      id: 'd1',
      name: 'baby',
      transport: 'bluetooth',
      connectionMode: 'wifi_network',
    });
    expect(device.connectionMode).toBe('wifi_network');
  });

  it.each([
    [{ target: 'wifi_network', state: 'switching', step: 'joining' }],
    [{ target: 'bluetooth', state: 'failed', step: 'verifying' }],
  ] as const)(
    'preserves connectionSwitch %o across updates (silent-drop rule)',
    (connectionSwitch) => {
      // Same rebuild-field-by-field hazard as apJoinState: a dropped connectionSwitch
      // would strand the connection modal with no error anywhere.
      const device = normalizeDevice({
        id: 'd1',
        name: 'baby',
        transport: 'bluetooth',
        connectionSwitch,
      });
      expect(device.connectionSwitch).toEqual(connectionSwitch);
    },
  );
});

describe('connectionModeOf', () => {
  it('applies the same migration default without mutating the device', () => {
    expect(connectionModeOf({ transport: 'bluetooth' })).toBe('bluetooth');
    expect(connectionModeOf({ transport: 'wifi' })).toBe('wifi_network');
    expect(connectionModeOf({ transport: 'wifi', connectionMode: 'bluetooth' })).toBe('bluetooth');
    expect(connectionModeOf({ transport: 'bluetooth', connectionMode: 'wifi_direct' })).toBe(
      'wifi_direct',
    );
    // 'off' must survive too: a sleeping device silently reverting to its
    // transport default would show a live mode for a device that is not there.
    expect(connectionModeOf({ transport: 'bluetooth', connectionMode: 'off' })).toBe('off');
    expect(connectionModeOf({ transport: 'wifi', connectionMode: 'off' })).toBe('off');
  });

  // Devices persist to AsyncStorage, so records written before this feature
  // carry the old vocabulary. `connectionModeOf` is the whole migration —
  // there is no separate upgrade step to forget to run.
  it('remaps legacy stored modes, splitting Wi-Fi on the last reported transport', () => {
    const legacy = (connectionMode: string, currentTransport?: string) =>
      connectionModeOf({
        transport: 'bluetooth',
        connectionMode,
        currentTransport,
      } as unknown as Parameters<typeof connectionModeOf>[0]);

    expect(legacy('low')).toBe('bluetooth');
    // A legacy Wi-Fi record splits on where the device actually was...
    expect(legacy('high', 'wifi_ap')).toBe('wifi_direct');
    expect(legacy('high', 'wifi_sta')).toBe('wifi_network');
    expect(legacy('wifi', 'wifi_ap')).toBe('wifi_direct');
    // ...and falls back to the household network when there is nothing to
    // split on: it is the only Wi-Fi mode every platform can reach.
    expect(legacy('high')).toBe('wifi_network');
    expect(legacy('wifi')).toBe('wifi_network');
  });
});

describe('isWifiMode', () => {
  it('groups the two Wi-Fi modes, which is what most consumers actually ask', () => {
    expect(isWifiMode('wifi_direct')).toBe(true);
    expect(isWifiMode('wifi_network')).toBe(true);
    expect(isWifiMode('bluetooth')).toBe(false);
  });
});

describe('isDeviceReachable', () => {
  it('is an OR across both radios, not the mode-keyed channel', () => {
    // A stale mode is exactly what the user would be trying to correct, so the
    // connection picker must stay usable over whichever link is actually alive.
    const base = { btState: 'disconnected', wifiState: 'disconnected' } as const;
    expect(isDeviceReachable({ ...base, btState: 'connected' })).toBe(true);
    expect(isDeviceReachable({ ...base, wifiState: 'connected', ip: '192.168.4.1' })).toBe(true);
    // Wi-Fi "connected" with no IP is not something the app can talk to.
    expect(isDeviceReachable({ ...base, wifiState: 'connected' })).toBe(false);
    expect(isDeviceReachable({ ...base, wifiState: 'error', ip: '192.168.4.1' })).toBe(false);
    expect(isDeviceReachable(base)).toBe(false);
  });
});
