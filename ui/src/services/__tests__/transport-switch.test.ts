import { makeDevice } from '@/__tests__/test-support';
import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
  ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
  SOFTAP_BLE_RECONNECT_DELAY_MS,
  WIFI_CONNECT_TIMEOUT_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import { fetchStatus, postTransport } from '@/services/http';
import * as networkBinding from '@/services/network-binding';
import { switchToHigh, switchToLow } from '@/services/transport-switch';
import type { Device } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';

type ProvisioningHandlers = {
  onNetworks: (list: string[]) => void;
  onReady: (ip: string) => void;
  onFailed: () => void;
};

const mockSubRemove = jest.fn();
let mockProvisioningHandlers: ProvisioningHandlers | null = null;

jest.mock('@/services/ble', () => ({
  __esModule: true,
  startAccessPoint: jest.fn(async () => undefined),
  switchTransport: jest.fn(async () => undefined),
  subscribeWifiProvisioning: jest.fn((_deviceId: string, handlers: ProvisioningHandlers) => {
    mockProvisioningHandlers = handlers;
    return { ready: Promise.resolve(), remove: mockSubRemove };
  }),
}));

jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchStatus: jest.fn(),
  postTransport: jest.fn(),
}));

jest.mock('@/services/network-binding', () => ({
  __esModule: true,
  isLocalNetworkJoinSupported: jest.fn(() => true),
}));

// `connectDevice` transitively imports the native BLE stack; mocked wholesale
// so the bounded reconnect loop is assertable without touching it.
jest.mock('@/utils/connect-device', () => ({
  __esModule: true,
  connectDevice: jest.fn(async () => undefined),
}));

const bleMock = ble as unknown as {
  startAccessPoint: jest.Mock;
  switchTransport: jest.Mock;
  subscribeWifiProvisioning: jest.Mock;
};
const statusMock = fetchStatus as unknown as jest.Mock;
const postTransportMock = postTransport as unknown as jest.Mock;
const joinSupportedMock = networkBinding.isLocalNetworkJoinSupported as unknown as jest.Mock;
const connectDeviceMock = connectDevice as unknown as jest.Mock;

const STA_STATUS = {
  mode: 'STA',
  current_transport: 'wifi_sta',
  provisioning_strategy: 'rejoin_first',
  ip: '192.168.1.50',
  storage_free: 1024,
};

const SWITCHING_HIGH = { energySwitch: { target: 'high', state: 'switching' } };
const FAILED_HIGH = { energySwitch: { target: 'high', state: 'failed' } };
const FAILED_LOW = { energySwitch: { target: 'low', state: 'failed' } };

function makeLowDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice(overrides);
}

function makeHighDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    energyMode: 'high',
    currentTransport: 'wifi_ap',
    ip: '192.168.4.1',
    wifiState: 'connected',
    btState: 'disconnected',
    ...overrides,
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockProvisioningHandlers = null;
  joinSupportedMock.mockReturnValue(true);
  statusMock.mockResolvedValue(STA_STATUS);
  postTransportMock.mockResolvedValue({ kind: 'switching', transport: 'ble' });
  connectDeviceMock.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('switchToHigh — guards and path selection', () => {
  it('marks switching optimistically, then fails closed without a live BLE link', async () => {
    const updateDevice = jest.fn();

    await switchToHigh(makeLowDevice({ btState: 'disconnected' }), { updateDevice });

    // Both entry points (START_AP / SWITCH:wifi) are BLE writes — nothing to
    // switch with. The picker's canEdit gate should prevent this; fail closed.
    expect(updateDevice).toHaveBeenNthCalledWith(1, 'device-1', SWITCHING_HIGH);
    expect(updateDevice).toHaveBeenNthCalledWith(2, 'device-1', FAILED_HIGH);
    expect(bleMock.startAccessPoint).not.toHaveBeenCalled();
    expect(bleMock.switchTransport).not.toHaveBeenCalled();
  });

  it('defaults preferHotspot to isLocalNetworkJoinSupported() — false forces the STA path', async () => {
    // The single gate that correctly puts web AND iOS (and Android < 29) on STA.
    joinSupportedMock.mockReturnValue(false);
    const updateDevice = jest.fn();

    await switchToHigh(makeLowDevice(), { updateDevice });

    expect(bleMock.switchTransport).toHaveBeenCalledWith('device-1', 'wifi');
    expect(bleMock.subscribeWifiProvisioning).not.toHaveBeenCalled();
  });
});

describe('switchToHigh — SoftAP path (Android)', () => {
  // Wrapped in an object: an async function RETURNING a promise would have
  // that promise adopted by the caller's `await`, i.e. the test would block on
  // the whole switch before it ever got to fire a provisioning event.
  async function startHotspotSwitch(updateDevice: jest.Mock): Promise<{ promise: Promise<void> }> {
    const promise = switchToHigh(makeLowDevice(), { updateDevice, preferHotspot: true });
    await flush(); // subscribe → ready → START_AP write
    return { promise };
  }

  it('subscribes before writing START_AP and hands off to useSoftApJoin on WIFI_READY', async () => {
    const updateDevice = jest.fn();
    const { promise } = await startHotspotSwitch(updateDevice);

    // Subscribe-then-write (the documented CCCD race), then the AP request.
    expect(bleMock.subscribeWifiProvisioning).toHaveBeenCalledWith('device-1', expect.any(Object));
    expect(bleMock.startAccessPoint).toHaveBeenCalledWith('device-1');

    mockProvisioningHandlers?.onReady('192.168.4.1');
    await promise;

    // `ip` + `wifi_ap` arm the always-mounted useSoftApJoin, which OWNS the
    // resolution (energyMode flips only on proven health) — so no
    // energyModeHighUpdate here, and the switch stays 'switching'.
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      ip: '192.168.4.1',
      connected: true,
      wifiState: 'connected',
      currentTransport: 'wifi_ap',
    });
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ energyMode: 'high' }),
    );
    expect(mockSubRemove).toHaveBeenCalled();
  });

  it('marks the switch failed on WIFI_FAILED', async () => {
    const updateDevice = jest.fn();
    const { promise } = await startHotspotSwitch(updateDevice);

    mockProvisioningHandlers?.onFailed();
    await promise;

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_HIGH);
    expect(mockSubRemove).toHaveBeenCalled();
  });

  it('marks the switch failed when no WIFI_READY arrives inside the connect budget', async () => {
    const updateDevice = jest.fn();
    const { promise } = await startHotspotSwitch(updateDevice);

    await jest.advanceTimersByTimeAsync(WIFI_CONNECT_TIMEOUT_MS);
    await promise;

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_HIGH);
  });

  it('marks the switch failed when the START_AP write itself rejects', async () => {
    bleMock.startAccessPoint.mockRejectedValue(new Error('gatt write failed'));
    const updateDevice = jest.fn();

    const { promise } = await startHotspotSwitch(updateDevice);
    await promise;

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_HIGH);
  });
});

describe('switchToHigh — STA path', () => {
  it('writes SWITCH:wifi then confirms over HTTP and lands in High', async () => {
    const updateDevice = jest.fn();

    await switchToHigh(makeLowDevice(), { updateDevice, preferHotspot: false });

    expect(bleMock.switchTransport).toHaveBeenCalledWith('device-1', 'wifi');
    // Confirm runs against the DEFAULT base (baby.local / EXPO_PUBLIC_API_URL)
    // with the dedicated ~60 s budget — the device's IP on its new network is
    // unknown until /status answers.
    expect(statusMock).toHaveBeenCalledWith(undefined, {
      timeoutsMs: ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
      retryDelaysMs: ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
    });
    // statusSyncUpdate + energyModeHighUpdate in one patch: mode flips, the
    // in-flight switch clears, and the stale BLE paint drops (exclusivity).
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      connected: true,
      ip: '192.168.1.50',
      provisioningStrategy: 'rejoin_first',
      currentTransport: 'wifi_sta',
      wifiState: 'connected',
      energyMode: 'high',
      energySwitch: undefined,
      btState: 'disconnected',
      paired: false,
    });
  });

  it('marks the switch failed when the confirm budget exhausts', async () => {
    statusMock.mockRejectedValue(new Error('no route'));
    const updateDevice = jest.fn();

    await switchToHigh(makeLowDevice(), { updateDevice, preferHotspot: false });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_HIGH);
  });

  it('marks the switch failed when the SWITCH:wifi write rejects, without probing', async () => {
    bleMock.switchTransport.mockRejectedValue(new Error('gatt write failed'));
    const updateDevice = jest.fn();

    await switchToHigh(makeLowDevice(), { updateDevice, preferHotspot: false });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_HIGH);
    expect(statusMock).not.toHaveBeenCalled();
  });
});

describe('switchToLow', () => {
  async function runSwitchToLow(
    device: Device,
    updateDevice: jest.Mock,
    reconnectRounds = 1,
  ): Promise<void> {
    const promise = switchToLow(device, { updateDevice });
    for (let i = 0; i < reconnectRounds; i++) {
      await jest.advanceTimersByTimeAsync(SOFTAP_BLE_RECONNECT_DELAY_MS);
      await flush();
    }
    await promise;
  }

  it('POSTs /transport ble to the device IP, reconnects BLE, and lands in Low', async () => {
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice(), updateDevice);

    expect(updateDevice).toHaveBeenNthCalledWith(1, 'device-1', {
      energySwitch: { target: 'low', state: 'switching' },
    });
    expect(postTransportMock).toHaveBeenCalledWith('ble', 'http://192.168.4.1');
    // The reconnect snapshot pins energyMode 'low' (BLE branch even though the
    // live Device still says 'high') and carries the in-flight switch (skips
    // the U8 boot probe).
    expect(connectDeviceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'device-1',
        energyMode: 'low',
        energySwitch: { target: 'low', state: 'switching' },
      }),
      expect.objectContaining({ updateDevice }),
    );
    // Pair success: back on BLE IS Low — softApLostUpdate + cleared switch.
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'ble',
      httpRetrying: false,
      apJoinState: undefined,
      energyMode: 'low',
      energySwitch: undefined,
    });
  });

  it('treats a no-op "active" answer like an accepted switch (BLE reconnect still runs)', async () => {
    postTransportMock.mockResolvedValue({ kind: 'active', transport: 'ble' });
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice(), updateDevice);

    expect(connectDeviceMock).toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith(
      'device-1',
      expect.objectContaining({ energyMode: 'low', energySwitch: undefined }),
    );
  });

  it.each([
    ['rejected (409 busy)', { kind: 'rejected', error: 'CAPTURE_IN_PROGRESS' }],
    ['failed (503 reverted)', { kind: 'failed' }],
  ])('surfaces a %s outcome as failed without touching BLE', async (_label, outcome) => {
    postTransportMock.mockResolvedValue(outcome);
    const updateDevice = jest.fn();

    await switchToLow(makeHighDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_LOW);
    expect(connectDeviceMock).not.toHaveBeenCalled();
  });

  it('marks the switch failed when the POST itself throws', async () => {
    postTransportMock.mockRejectedValue(new Error('network down'));
    const updateDevice = jest.fn();

    await switchToLow(makeHighDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_LOW);
    expect(connectDeviceMock).not.toHaveBeenCalled();
  });

  it('bounds the BLE reconnect and fails once the attempts are spent (device reverts)', async () => {
    connectDeviceMock.mockRejectedValue(new Error('not advertising yet'));
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice(), updateDevice, ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS);

    expect(connectDeviceMock).toHaveBeenCalledTimes(ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS);
    // The firmware's bounded LINK_READY wait expires and it reverts to Wi-Fi;
    // the app stays High and surfaces the failure.
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', FAILED_LOW);
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ energyMode: 'low', energySwitch: undefined }),
    );
  });

  it('falls back to the default host when the device has no IP', async () => {
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice({ ip: undefined }), updateDevice);

    expect(postTransportMock).toHaveBeenCalledWith('ble', undefined);
  });
});
