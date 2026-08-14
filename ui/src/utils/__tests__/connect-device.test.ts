import { makeDevice } from '@/__tests__/test-support';
import * as ble from '@/services/ble';
import { fetchHealth, fetchStatus } from '@/services/http';
import { connectDevice } from '@/utils/connect-device';

jest.mock('@/services/ble', () => ({
  __esModule: true,
  pairDevice: jest.fn(),
}));

jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchHealth: jest.fn(),
  fetchStatus: jest.fn(),
}));

const pairMock = ble.pairDevice as jest.Mock;
const healthMock = fetchHealth as jest.Mock;
const statusMock = fetchStatus as jest.Mock;

/** A device the app remembers as being on the household network. */
function makeWifiModeDevice(overrides = {}) {
  return makeDevice({
    connectionMode: 'wifi_network',
    currentTransport: 'wifi_sta',
    ip: '192.168.1.42',
    wifiState: 'connected',
    btState: 'disconnected',
    ...overrides,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

/**
 * The reverse of the U8 boot probe.
 *
 * The device forgets its network on every power cycle and always comes back
 * advertising on Bluetooth, so a device the app remembers as Wi-Fi is routinely
 * unreachable over HTTP through no fault of its own. Chasing it onto BLE is what
 * stops that being a dead end.
 */
describe('connectDevice — HTTP fails, device is back on Bluetooth', () => {
  it('pairs over BLE and lands on Bluetooth mode', async () => {
    healthMock.mockResolvedValue(false);
    pairMock.mockResolvedValue(undefined);
    const updateDevice = jest.fn();

    await connectDevice(makeWifiModeDevice(), { updateDevice });

    expect(pairMock).toHaveBeenCalledWith('device-1');
    // The Wi-Fi paint has to go with it: mode alone would leave `ip` and
    // `currentTransport` describing a link that no longer exists.
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'ble',
      httpRetrying: false,
      apJoinState: undefined,
      connectionMode: 'bluetooth',
      paired: true,
      connected: true,
      btState: 'connected',
    });
  });

  it('does not throw once the BLE pair has succeeded', async () => {
    healthMock.mockResolvedValue(false);
    pairMock.mockResolvedValue(undefined);

    await expect(
      connectDevice(makeWifiModeDevice(), { updateDevice: jest.fn() }),
    ).resolves.toBeUndefined();
  });

  it('surfaces the original Wi-Fi failure when the BLE pair also fails', async () => {
    healthMock.mockResolvedValue(false);
    pairMock.mockRejectedValue(new Error('not advertising'));
    const updateDevice = jest.fn();

    await expect(
      connectDevice(makeWifiModeDevice(), {
        updateDevice,
        connectionFailedMessage: 'Connection failed',
      }),
    ).rejects.toThrow('Connection failed');

    // Not left reporting `connected` for a link that is gone.
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      connected: false,
      wifiState: 'error',
    });
  });
});

describe('connectDevice — when the reverse probe must NOT run', () => {
  it('skips it for a Wi-Fi-added device, which has no Bluetooth identity', async () => {
    healthMock.mockResolvedValue(false);
    const updateDevice = jest.fn();

    await expect(
      connectDevice(makeWifiModeDevice({ transport: 'wifi' }), { updateDevice }),
    ).rejects.toThrow();

    expect(pairMock).not.toHaveBeenCalled();
  });

  it('skips it while a connection switch is in flight — the switch owns the outcome', async () => {
    healthMock.mockResolvedValue(false);
    const updateDevice = jest.fn();

    await expect(
      connectDevice(
        makeWifiModeDevice({
          connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'verifying' },
        }),
        { updateDevice },
      ),
    ).rejects.toThrow();

    expect(pairMock).not.toHaveBeenCalled();
  });

  it('skips it when the caller passes skipBootProbe', async () => {
    healthMock.mockResolvedValue(false);
    const updateDevice = jest.fn();

    await expect(
      connectDevice(makeWifiModeDevice(), { updateDevice, skipBootProbe: true }),
    ).rejects.toThrow();

    expect(pairMock).not.toHaveBeenCalled();
  });

  it('never runs on a healthy Wi-Fi device', async () => {
    healthMock.mockResolvedValue(true);
    const updateDevice = jest.fn();

    await connectDevice(makeWifiModeDevice(), { updateDevice });

    expect(pairMock).not.toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      connected: true,
      wifiState: 'connected',
    });
  });
});

describe('connectDevice — the BLE branch is unchanged', () => {
  it('claims Bluetooth mode on a proven pair', async () => {
    pairMock.mockResolvedValue(undefined);
    const updateDevice = jest.fn();

    await connectDevice(makeDevice({ connectionMode: 'off' }), { updateDevice });

    expect(healthMock).not.toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      paired: true,
      connected: true,
      btState: 'connected',
      connectionMode: 'bluetooth',
    });
  });

  it('still probes HTTP when the pair fails (U8, the original direction)', async () => {
    pairMock.mockRejectedValue(new Error('no central'));
    statusMock.mockResolvedValue({ current_transport: 'wifi_sta', ip: '192.168.1.42' });
    const updateDevice = jest.fn();

    await connectDevice(makeDevice({ connectionMode: 'bluetooth' }), { updateDevice });

    expect(statusMock).toHaveBeenCalled();
  });
});
