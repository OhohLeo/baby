import { energyModeOf, normalizeDevice } from '@/utils/device-helpers';

describe('normalizeDevice', () => {
  it('preserves v2 currentTransport and provisioningStrategy across updates', () => {
    const device = normalizeDevice({
      id: 'd1',
      name: 'baby',
      transport: 'bluetooth',
      currentTransport: 'idle',
      provisioningStrategy: 'scan_first',
      btState: 'connected',
      wifiState: 'disconnected',
      paired: true,
      connected: true,
    });
    expect(device.currentTransport).toBe('idle');
    expect(device.provisioningStrategy).toBe('scan_first');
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

  // exclusive-energy-modes: the migration default lives in normalizeDevice so
  // it covers storage load, addDevice and every updateDevice in one place.
  it.each([
    ['bluetooth', 'low'],
    ['wifi', 'high'],
  ] as const)('always emits energyMode: a %s-added device defaults to %s', (transport, mode) => {
    const device = normalizeDevice({ id: 'd1', name: 'baby', transport });
    expect(device.energyMode).toBe(mode);
  });

  it('preserves an explicit energyMode over the transport default', () => {
    // A BLE-added device that switched to High must not snap back to 'low' on
    // the next updateDevice pass.
    const device = normalizeDevice({
      id: 'd1',
      name: 'baby',
      transport: 'bluetooth',
      energyMode: 'high',
    });
    expect(device.energyMode).toBe('high');
  });

  it.each([
    [{ target: 'high', state: 'switching' }],
    [{ target: 'low', state: 'failed' }],
  ] as const)('preserves energySwitch %o across updates (silent-drop rule)', (energySwitch) => {
    // Same rebuild-field-by-field hazard as apJoinState: a dropped energySwitch
    // would freeze the switching blink / failure dialog with no error anywhere.
    const device = normalizeDevice({
      id: 'd1',
      name: 'baby',
      transport: 'bluetooth',
      energySwitch,
    });
    expect(device.energySwitch).toEqual(energySwitch);
  });
});

describe('energyModeOf', () => {
  it('applies the same migration default without mutating the device', () => {
    expect(energyModeOf({ transport: 'bluetooth' })).toBe('low');
    expect(energyModeOf({ transport: 'wifi' })).toBe('high');
    expect(energyModeOf({ transport: 'wifi', energyMode: 'low' })).toBe('low');
    expect(energyModeOf({ transport: 'bluetooth', energyMode: 'high' })).toBe('high');
  });
});
