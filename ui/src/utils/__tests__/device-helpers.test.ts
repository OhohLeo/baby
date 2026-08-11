import { normalizeDevice } from '@/utils/device-helpers';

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
});
