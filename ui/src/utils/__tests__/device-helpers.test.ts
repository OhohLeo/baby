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
});
