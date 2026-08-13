import { makeDevice } from '@/__tests__/test-support';
import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
  ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
  SOFTAP_BLE_RECONNECT_DELAY_MS,
  WIFI_CONNECT_TIMEOUT_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import { fetchStatus, postSleep, postTransport } from '@/services/http';
import * as networkBinding from '@/services/network-binding';
import {
  switchToBluetooth,
  switchToOff,
  switchToWifiDirect,
  switchToWifiNetwork,
} from '@/services/transport-switch';
import { connectionSwitchFailedUpdate } from '@/utils/wifi-provisioning';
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
  writeSleep: jest.fn(async () => undefined),
  subscribeWifiProvisioning: jest.fn((_deviceId: string, handlers: ProvisioningHandlers) => {
    mockProvisioningHandlers = handlers;
    return { ready: Promise.resolve(), remove: mockSubRemove };
  }),
}));

jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchStatus: jest.fn(),
  postTransport: jest.fn(),
  postSleep: jest.fn(),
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
  ssid: 'home-net',
  ip: '192.168.1.50',
  storage_free: 1024,
};

// Every attempt opens on the write step; `step` is what the connection modal's
// progress list reads, so which row a failure lands on is asserted too.
const SWITCHING_DIRECT = {
  connectionSwitch: { target: 'wifi_direct', state: 'switching', step: 'requesting' },
};
const SWITCHING_NETWORK = {
  connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'requesting' },
};
const failedDirect = (step: string) => ({
  connectionSwitch: { target: 'wifi_direct', state: 'failed', step },
});
const failedNetwork = (step: string) => ({
  connectionSwitch: { target: 'wifi_network', state: 'failed', step },
});
const failedBluetooth = (step: string) => ({
  connectionSwitch: { target: 'bluetooth', state: 'failed', step },
});

function makeLowDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice(overrides);
}

function makeHighDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    connectionMode: 'wifi_network',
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

describe('the two Wi-Fi entry points — guards and routing', () => {
  it.each([
    ['switchToWifiDirect', switchToWifiDirect, SWITCHING_DIRECT, failedDirect],
    ['switchToWifiNetwork', switchToWifiNetwork, SWITCHING_NETWORK, failedNetwork],
  ] as const)(
    '%s marks switching, then fails closed without a live BLE link',
    async (_name, run, switching, failed) => {
      const updateDevice = jest.fn();

      await run(makeLowDevice({ btState: 'disconnected' }), { updateDevice });

      // Both entry points (START_AP / SWITCH:wifi) are BLE writes — nothing to
      // switch with. The picker's canEdit gate should prevent this; fail closed.
      expect(updateDevice).toHaveBeenNthCalledWith(1, 'device-1', switching);
      expect(updateDevice).toHaveBeenNthCalledWith(2, 'device-1', failed('requesting'));
      expect(bleMock.startAccessPoint).not.toHaveBeenCalled();
      expect(bleMock.switchTransport).not.toHaveBeenCalled();
    },
  );

  it('each entry point takes its own route — no platform sniffing left', async () => {
    // This used to be one function choosing between the two on
    // `isLocalNetworkJoinSupported()`. The mode IS the choice now, so the
    // predicate must not influence which wire call happens: the picker decides
    // whether to OFFER the hotspot mode, and nothing re-decides here.
    joinSupportedMock.mockReturnValue(false);
    const updateDevice = jest.fn();

    await switchToWifiNetwork(makeLowDevice(), { updateDevice });

    expect(bleMock.switchTransport).toHaveBeenCalledWith('device-1', 'wifi');
    expect(bleMock.subscribeWifiProvisioning).not.toHaveBeenCalled();
  });
});

describe('switchToWifiDirect — device hotspot', () => {
  // Wrapped in an object: an async function RETURNING a promise would have
  // that promise adopted by the caller's `await`, i.e. the test would block on
  // the whole switch before it ever got to fire a provisioning event.
  async function startHotspotSwitch(updateDevice: jest.Mock): Promise<{ promise: Promise<void> }> {
    const promise = switchToWifiDirect(makeLowDevice(), { updateDevice });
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
    // resolution (connectionMode flips only on proven health) — so no
    // connectionModeWifiUpdate here, and the switch stays 'switching'.
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      ip: '192.168.4.1',
      connected: true,
      wifiState: 'connected',
      currentTransport: 'wifi_ap',
      // The step moves in the SAME patch as the hand-off, so the modal's list
      // does not stall on `bringUp` until useSoftApJoin's first write.
      connectionSwitch: { target: 'wifi_direct', state: 'switching', step: 'joining' },
    });
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ connectionMode: 'wifi_network' }),
    );
    expect(mockSubRemove).toHaveBeenCalled();
  });

  it('marks the switch failed on WIFI_FAILED', async () => {
    const updateDevice = jest.fn();
    const { promise } = await startHotspotSwitch(updateDevice);

    mockProvisioningHandlers?.onFailed();
    await promise;

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedDirect('bringUp'));
    expect(mockSubRemove).toHaveBeenCalled();
  });

  it('marks the switch failed when no WIFI_READY arrives inside the connect budget', async () => {
    const updateDevice = jest.fn();
    const { promise } = await startHotspotSwitch(updateDevice);

    await jest.advanceTimersByTimeAsync(WIFI_CONNECT_TIMEOUT_MS);
    await promise;

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedDirect('bringUp'));
  });

  it('marks the switch failed when the START_AP write itself rejects', async () => {
    bleMock.startAccessPoint.mockRejectedValue(new Error('gatt write failed'));
    const updateDevice = jest.fn();

    const { promise } = await startHotspotSwitch(updateDevice);
    await promise;

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedDirect('bringUp'));
  });
});

describe('switchToWifiNetwork — household network', () => {
  it('writes SWITCH:wifi then confirms over HTTP and lands on Wi-Fi', async () => {
    const updateDevice = jest.fn();

    await switchToWifiNetwork(makeLowDevice(), { updateDevice });

    expect(bleMock.switchTransport).toHaveBeenCalledWith('device-1', 'wifi');
    // Confirm runs against the DEFAULT base (baby.local / EXPO_PUBLIC_API_URL)
    // with the dedicated ~60 s budget — the device's IP on its new network is
    // unknown until /status answers.
    expect(statusMock).toHaveBeenCalledWith(undefined, {
      timeoutsMs: ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
      retryDelaysMs: ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
    });
    // statusSyncUpdate + connectionModeWifiUpdate in one patch: mode flips, the
    // in-flight switch clears, and the stale BLE paint drops (exclusivity).
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      connected: true,
      ip: '192.168.1.50',
      ssid: 'home-net',
      currentTransport: 'wifi_sta',
      wifiState: 'connected',
      connectionMode: 'wifi_network',
      connectionSwitch: undefined,
      btState: 'disconnected',
      paired: false,
    });
  });

  it('marks the switch failed when the confirm budget exhausts', async () => {
    statusMock.mockRejectedValue(new Error('no route'));
    const updateDevice = jest.fn();

    await switchToWifiNetwork(makeLowDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedNetwork('verifying'));
  });

  it('never revives a switch the device already failed (SWITCH_FAILED races the write)', async () => {
    // The device's own SWITCH_FAILED: notify arrives on the Status
    // characteristic and can land BEFORE the write that triggered it resolves.
    // A plain patch would overwrite it with `state: 'switching'` and leave the
    // modal spinning on a switch the device has already refused — hence the
    // functional form, resolved here against the state that notify produced.
    statusMock.mockRejectedValue(new Error('no route'));
    const alreadyFailed = makeLowDevice(connectionSwitchFailedUpdate('wifi_network', 'bringUp'));
    const patches: Partial<Device>[] = [];
    const updateDevice = jest.fn((_id: string, patch: unknown) => {
      patches.push(typeof patch === 'function' ? patch(alreadyFailed) : patch);
    });

    await switchToWifiNetwork(alreadyFailed, { updateDevice });

    // The `verifying` step advance resolved to a no-op.
    expect(patches).not.toContainEqual({
      connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'verifying' },
    });
    expect(patches).toContainEqual({});
  });

  it('marks the switch failed when the SWITCH:wifi write rejects, without probing', async () => {
    bleMock.switchTransport.mockRejectedValue(new Error('gatt write failed'));
    const updateDevice = jest.fn();

    await switchToWifiNetwork(makeLowDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedNetwork('requesting'));
    expect(statusMock).not.toHaveBeenCalled();
  });
});

describe('switchToBluetooth', () => {
  async function runSwitchToLow(
    device: Device,
    updateDevice: jest.Mock,
    reconnectRounds = 1,
  ): Promise<void> {
    const promise = switchToBluetooth(device, { updateDevice });
    for (let i = 0; i < reconnectRounds; i++) {
      await jest.advanceTimersByTimeAsync(SOFTAP_BLE_RECONNECT_DELAY_MS);
      await flush();
    }
    await promise;
  }

  it('POSTs /transport ble to the device IP, reconnects BLE, and lands on Bluetooth', async () => {
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice(), updateDevice);

    expect(updateDevice).toHaveBeenNthCalledWith(1, 'device-1', {
      connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'requesting' },
    });
    expect(postTransportMock).toHaveBeenCalledWith('ble', 'http://192.168.4.1');
    // The reconnect is forced onto BLE (even though the live Device still says
    // 'wifi') with the U8 boot probe off — the old HTTP surface must not be
    // adopted as Wi-Fi mid-switch.
    expect(connectDeviceMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'device-1' }),
      expect.objectContaining({ updateDevice, via: 'ble', skipBootProbe: true }),
    );
    // Pair success: back on BLE IS Bluetooth — softApLostUpdate + cleared switch.
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'ble',
      httpRetrying: false,
      apJoinState: undefined,
      connectionMode: 'bluetooth',
      connectionSwitch: undefined,
    });
  });

  it('treats a no-op "active" answer like an accepted switch (BLE reconnect still runs)', async () => {
    postTransportMock.mockResolvedValue({ kind: 'active', transport: 'ble' });
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice(), updateDevice);

    expect(connectDeviceMock).toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith(
      'device-1',
      expect.objectContaining({ connectionMode: 'bluetooth', connectionSwitch: undefined }),
    );
  });

  it.each([
    ['rejected (409 busy)', { kind: 'rejected', error: 'CAPTURE_IN_PROGRESS' }],
    ['failed (503 reverted)', { kind: 'failed' }],
  ])('surfaces a %s outcome as failed without touching BLE', async (_label, outcome) => {
    postTransportMock.mockResolvedValue(outcome);
    const updateDevice = jest.fn();

    await switchToBluetooth(makeHighDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedBluetooth('requesting'));
    expect(connectDeviceMock).not.toHaveBeenCalled();
  });

  it('marks the switch failed when the POST itself throws', async () => {
    postTransportMock.mockRejectedValue(new Error('network down'));
    const updateDevice = jest.fn();

    await switchToBluetooth(makeHighDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedBluetooth('requesting'));
    expect(connectDeviceMock).not.toHaveBeenCalled();
  });

  it('bounds the BLE reconnect and fails once the attempts are spent (device reverts)', async () => {
    connectDeviceMock.mockRejectedValue(new Error('not advertising yet'));
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice(), updateDevice, ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS);

    expect(connectDeviceMock).toHaveBeenCalledTimes(ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS);
    // The firmware's bounded LINK_READY wait expires and it reverts to Wi-Fi;
    // the app stays on Wi-Fi and surfaces the failure.
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedBluetooth('verifying'));
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ connectionMode: 'bluetooth', connectionSwitch: undefined }),
    );
  });

  it('falls back to the default host when the device has no IP', async () => {
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice({ ip: undefined }), updateDevice);

    expect(postTransportMock).toHaveBeenCalledWith('ble', undefined);
  });
});

/**
 * → No connection. The affordance `ble-heartbeat-deep-sleep-status` deferred:
 * `ble.writeSleep` shipped there with no caller but its own unit test.
 */
describe('switchToOff — deep sleep over whichever radio is live', () => {
  const sleepMock = postSleep as jest.MockedFunction<typeof postSleep>;
  const writeSleepMock = ble.writeSleep as jest.MockedFunction<typeof ble.writeSleep>;

  it('writes the BLE SLEEP opcode when Bluetooth is the live link', async () => {
    const updateDevice = jest.fn();

    await switchToOff(makeLowDevice({ btState: 'connected' }), { updateDevice });

    expect(writeSleepMock).toHaveBeenCalledWith('device-1');
    expect(sleepMock).not.toHaveBeenCalled();
    // No progress marker on the happy path: the marker is what puts the
    // connection modal on screen, and a single round trip has nothing to narrate.
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      connectionMode: 'off',
      connectionSwitch: undefined,
    });
  });

  it('leaves the sleeping presentation to the session hook on the BLE path', async () => {
    // `GOING_TO_SLEEP` is what flips btState and records the notification —
    // duplicating either here would double-report the same transition.
    const updateDevice = jest.fn();

    await switchToOff(makeLowDevice({ btState: 'connected' }), { updateDevice });

    const patch = updateDevice.mock.calls[0][1];
    expect(patch).not.toHaveProperty('btState');
    expect(patch).not.toHaveProperty('wifiState');
  });

  it('POSTs /sleep to the device IP when Wi-Fi is the live link', async () => {
    sleepMock.mockResolvedValue(true);
    const updateDevice = jest.fn();

    await switchToOff(makeHighDevice(), { updateDevice });

    expect(sleepMock).toHaveBeenCalledWith('http://192.168.4.1');
    expect(writeSleepMock).not.toHaveBeenCalled();
    // No GOING_TO_SLEEP arrives on this path — BLE is down by construction —
    // so the Wi-Fi paint has to be cleared right here.
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      connectionMode: 'off',
      connectionSwitch: undefined,
      connected: false,
      wifiState: 'disconnected',
      btState: 'sleeping',
      currentTransport: 'idle',
      ip: undefined,
      httpRetrying: false,
      apJoinState: undefined,
    });
  });

  it('surfaces a refusal instead of claiming the device slept', async () => {
    // The contract's 500 — the device could not begin the sequence and stays
    // awake. Silence here would leave the picker showing a mode that is a lie.
    sleepMock.mockResolvedValue(false);
    const updateDevice = jest.fn();

    await switchToOff(makeHighDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenCalledWith(
      'device-1',
      connectionSwitchFailedUpdate('off', 'requesting'),
    );
  });

  it('surfaces a thrown transport error the same way', async () => {
    sleepMock.mockRejectedValue(new Error('network down'));
    const updateDevice = jest.fn();

    await switchToOff(makeHighDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenCalledWith(
      'device-1',
      connectionSwitchFailedUpdate('off', 'requesting'),
    );
  });
});
