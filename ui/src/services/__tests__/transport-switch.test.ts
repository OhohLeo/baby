import { makeDevice } from '@/__tests__/test-support';
import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  WIFI_TO_BLE_RECONNECT_DELAY_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import { fetchHealth, fetchStatus, postSleep, postBluetooth } from '@/services/http';
import {
  switchToBluetooth,
  switchToOff,
  switchToWifiHotspot,
  switchToWifiNetwork,
} from '@/services/transport-switch';
import { startHotspot, stopHotspot } from '@/services/hotspot';
import { connectionSwitchFailedUpdate } from '@/utils/wifi-provisioning';
import type { Device } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';

const mockSubRemove = jest.fn();

let mockProvisioningHandlers: {
  onNetworks: (list: string[]) => void;
  onReady: (ip: string) => void;
  onFailed: () => void;
} | null = null;

jest.mock('@/services/ble', () => ({
  __esModule: true,
  switchTransport: jest.fn(async () => undefined),
  writeSleep: jest.fn(async () => undefined),
  startHotspot: jest.fn(async () => undefined),
  subscribeWifiProvisioning: jest.fn((_deviceId: string, handlers) => {
    mockProvisioningHandlers = handlers;
    return { ready: Promise.resolve(), remove: mockSubRemove };
  }),
}));

jest.mock('@/services/hotspot', () => ({
  __esModule: true,
  startHotspot: jest.fn(),
  stopHotspot: jest.fn(async () => undefined),
}));

jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchHealth: jest.fn(),
  fetchStatus: jest.fn(),
  postBluetooth: jest.fn(),
  postSleep: jest.fn(),
}));

// `connectDevice` transitively imports the native BLE stack; mocked wholesale
// so the bounded reconnect loop is assertable without touching it.
jest.mock('@/utils/connect-device', () => ({
  __esModule: true,
  connectDevice: jest.fn(async () => undefined),
}));

const bleMock = ble as unknown as {
  switchTransport: jest.Mock;
  startHotspot: jest.Mock;
  subscribeWifiProvisioning: jest.Mock;
};
const startHotspotMock = startHotspot as unknown as jest.Mock;
const stopHotspotMock = stopHotspot as unknown as jest.Mock;
const statusMock = fetchStatus as unknown as jest.Mock;
const healthMock = fetchHealth as unknown as jest.Mock;
const postBluetoothMock = postBluetooth as unknown as jest.Mock;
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
const SWITCHING_NETWORK = {
  connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'requesting' },
};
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
    currentTransport: 'wifi_sta',
    ip: '192.168.1.50',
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
  statusMock.mockResolvedValue(STA_STATUS);
  healthMock.mockResolvedValue(true);
  startHotspotMock.mockResolvedValue({
    kind: 'started',
    ssid: 'AndroidShare_1234',
    passphrase: 'hunter2hunter2',
  });
  postBluetoothMock.mockResolvedValue({ kind: 'switching', transport: 'ble' });
  connectDeviceMock.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the Wi-Fi entry point — guards and routing', () => {
  it('marks switching, then fails closed without a live BLE link', async () => {
    const updateDevice = jest.fn();

    await switchToWifiNetwork(makeLowDevice({ btState: 'disconnected' }), { updateDevice });

    // The entry point is a BLE write — nothing to switch with. The picker's
    // canEdit gate should prevent this; fail closed.
    expect(updateDevice).toHaveBeenNthCalledWith(1, 'device-1', SWITCHING_NETWORK);
    expect(updateDevice).toHaveBeenNthCalledWith(2, 'device-1', failedNetwork('requesting'));
    expect(bleMock.switchTransport).not.toHaveBeenCalled();
  });
});

describe('switchToWifiHotspot — the phone hosts the network', () => {
  // Wrapped in an object: an async function RETURNING a promise would have that
  // promise adopted by the caller's `await`, i.e. the test would block on the
  // whole switch before it ever got to fire a provisioning event.
  async function start(updateDevice: jest.Mock): Promise<{ promise: Promise<void> }> {
    const promise = switchToWifiHotspot(makeLowDevice(), { updateDevice });
    await flush(); // startHotspot → subscribe → ready → HOTSPOT: write
    return { promise };
  }

  it('raises the hotspot, then forwards ITS generated credentials over BLE', async () => {
    const updateDevice = jest.fn();
    const { promise } = await start(updateDevice);

    // The whole point of the inversion: the app creates the network and tells
    // the device how to join it, rather than joining one the device raised.
    expect(startHotspotMock).toHaveBeenCalled();
    // Subscribe-then-write is the documented CCCD race.
    expect(bleMock.subscribeWifiProvisioning).toHaveBeenCalledWith('device-1', expect.any(Object));
    expect(bleMock.startHotspot).toHaveBeenCalledWith(
      'device-1',
      'AndroidShare_1234',
      'hunter2hunter2',
    );

    mockProvisioningHandlers?.onReady('192.168.43.7');
    await promise;

    // The device's own DHCP address, learned over BLE before the firmware tears
    // BLE down — the same way the household-network path learns it.
    expect(updateDevice).toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({
        ip: '192.168.43.7',
        currentTransport: 'wifi_hotspot',
        ssid: 'AndroidShare_1234',
      }),
    );
    expect(updateDevice).toHaveBeenLastCalledWith(
      'device-1',
      expect.objectContaining({ connectionMode: 'wifi_hotspot' }),
    );
    expect(mockSubRemove).toHaveBeenCalled();
  });

  it('never writes to BLE when the hotspot could not be raised', async () => {
    const updateDevice = jest.fn();
    startHotspotMock.mockResolvedValue({ kind: 'wifi-off' });

    await switchToWifiHotspot(makeLowDevice(), { updateDevice });

    expect(bleMock.startHotspot).not.toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      connectionSwitch: {
        target: 'wifi_hotspot',
        state: 'failed',
        step: 'requesting',
        // Carried through so the modal can name the remedy ("turn Wi-Fi on")
        // instead of a generic "could not switch connection mode".
        reason: 'wifi-off',
      },
    });
  });

  it('carries the permission refusal reason to the modal', async () => {
    const updateDevice = jest.fn();
    startHotspotMock.mockResolvedValue({ kind: 'permission' });

    await switchToWifiHotspot(makeLowDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith(
      'device-1',
      expect.objectContaining({
        connectionSwitch: expect.objectContaining({ state: 'failed', reason: 'permission' }),
      }),
    );
  });

  it('hands over to the pick-a-network flow when the user already has a hotspot up', async () => {
    // NOT a failure, and deliberately not "turn yours off first": the network
    // already running shares real internet, Android permits only one at a time,
    // and no public API could turn it back on for them afterwards. The camera
    // scans and the user picks theirs — the same list-and-password path the
    // household network walks, with the MODE unchanged so it is still recorded
    // (and iconified) as a phone hotspot.
    const updateDevice = jest.fn();
    startHotspotMock.mockResolvedValue({ kind: 'tethering-active' });

    await switchToWifiHotspot(makeLowDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', {
      connectionSwitch: {
        target: 'wifi_hotspot',
        state: 'switching',
        step: 'scanning',
        reason: 'tethering-active',
      },
    });
    // Nothing was written to the device: the user has to name the network first.
    expect(bleMock.startHotspot).not.toHaveBeenCalled();
    // And nothing was torn down — their hotspot is not ours to stop.
    expect(stopHotspotMock).not.toHaveBeenCalled();
  });

  it('tears the hotspot back down when the device never joins it', async () => {
    // Otherwise the phone keeps hosting a network nobody is on, for the rest of
    // the session, draining the battery for no one.
    const updateDevice = jest.fn();
    const { promise } = await start(updateDevice);

    mockProvisioningHandlers?.onFailed();
    await promise;

    expect(stopHotspotMock).toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith(
      'device-1',
      connectionSwitchFailedUpdate('wifi_hotspot', 'bringUp'),
    );
  });

  it('tears the hotspot down when the device joins but the app cannot reach it', async () => {
    // THE risk this mode carries: with the phone hosting, there is no `Network`
    // to bind the process to, so an unbound socket may leave over cellular
    // instead of finding the device on the tether subnet. A device that
    // associated but does not answer /health is exactly that symptom.
    const updateDevice = jest.fn();
    healthMock.mockResolvedValue(false);
    const { promise } = await start(updateDevice);

    mockProvisioningHandlers?.onReady('192.168.43.7');
    await promise;

    expect(stopHotspotMock).toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith(
      'device-1',
      connectionSwitchFailedUpdate('wifi_hotspot', 'verifying'),
    );
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ connectionMode: 'wifi_hotspot' }),
    );
  });

  it('fails closed without a live BLE link, and never raises a hotspot', async () => {
    const updateDevice = jest.fn();

    await switchToWifiHotspot(makeLowDevice({ btState: 'disconnected' }), { updateDevice });

    expect(startHotspotMock).not.toHaveBeenCalled();
    expect(updateDevice).toHaveBeenLastCalledWith(
      'device-1',
      connectionSwitchFailedUpdate('wifi_hotspot', 'requesting'),
    );
  });
});

describe('switchToWifiNetwork — household network', () => {
  it('opens the switch on the scanning step and writes nothing on the wire', async () => {
    // "Rejoin network" is a full provisioning run now: the device stores no
    // credentials, so there is nothing to rejoin and SWITCH:wifi would be
    // refused. This function only opens the switch — `WifiManualForm`, mounted
    // by the modal for a wifi_network target, does the scanning and the
    // CONNECT: write.
    const updateDevice = jest.fn();

    await switchToWifiNetwork(makeLowDevice(), { updateDevice });

    expect(bleMock.switchTransport).not.toHaveBeenCalled();
    expect(statusMock).not.toHaveBeenCalled();
    expect(updateDevice).toHaveBeenNthCalledWith(1, 'device-1', SWITCHING_NETWORK);
    expect(updateDevice).toHaveBeenCalledTimes(2);
  });

  it('hands the modal the scanning step', async () => {
    const patches: Partial<Device>[] = [];
    const device = makeLowDevice();
    const updateDevice = jest.fn((_id: string, patch: unknown) => {
      patches.push(typeof patch === 'function' ? patch(device) : patch);
    });

    await switchToWifiNetwork(device, { updateDevice });

    expect(patches).toContainEqual({
      connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'scanning' },
    });
  });

  it('never revives a switch the device already failed', async () => {
    // The device's own SWITCH_FAILED: notify arrives on the Status
    // characteristic and can land BEFORE the step advance runs. A plain patch
    // would overwrite it with `state: 'switching'` and leave the modal spinning
    // on a switch the device has already refused — hence the functional form,
    // resolved here against the state that notify produced.
    const alreadyFailed = makeLowDevice(connectionSwitchFailedUpdate('wifi_network', 'bringUp'));
    const patches: Partial<Device>[] = [];
    const updateDevice = jest.fn((_id: string, patch: unknown) => {
      patches.push(typeof patch === 'function' ? patch(alreadyFailed) : patch);
    });

    await switchToWifiNetwork(alreadyFailed, { updateDevice });

    expect(patches).not.toContainEqual({
      connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'scanning' },
    });
    expect(patches).toContainEqual({});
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
      await jest.advanceTimersByTimeAsync(WIFI_TO_BLE_RECONNECT_DELAY_MS);
      await flush();
    }
    await promise;
  }

  it('POSTs /bluetooth to the device IP, reconnects BLE, and lands on Bluetooth', async () => {
    const updateDevice = jest.fn();

    await runSwitchToLow(makeHighDevice(), updateDevice);

    expect(updateDevice).toHaveBeenNthCalledWith(1, 'device-1', {
      connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'requesting' },
    });
    expect(postBluetoothMock).toHaveBeenCalledWith('http://192.168.1.50');
    // The reconnect is forced onto BLE (even though the live Device still says
    // 'wifi') with the U8 boot probe off — the old HTTP surface must not be
    // adopted as Wi-Fi mid-switch.
    expect(connectDeviceMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'device-1' }),
      expect.objectContaining({ updateDevice, via: 'ble', skipBootProbe: true }),
    );
    // Pair success: back on BLE IS Bluetooth — wifiLostUpdate + cleared switch.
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

  it('settles the mode without any HTTP when BLE is already the live link', async () => {
    // The recovery path for a device left at `'off'`: it is paired over BLE
    // again, so there is nothing to switch. Falling through would POST to an
    // undefined IP and report a failure for a link that is working.
    const updateDevice = jest.fn();

    await switchToBluetooth(makeDevice({ connectionMode: 'off', btState: 'connected' }), {
      updateDevice,
    });

    expect(postBluetoothMock).not.toHaveBeenCalled();
    expect(connectDeviceMock).not.toHaveBeenCalled();
    expect(updateDevice).toHaveBeenCalledTimes(1);
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      connectionMode: 'bluetooth',
      connectionSwitch: undefined,
    });
  });

  it('treats a no-op "active" answer like an accepted switch (BLE reconnect still runs)', async () => {
    postBluetoothMock.mockResolvedValue({ kind: 'active', transport: 'ble' });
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
    postBluetoothMock.mockResolvedValue(outcome);
    const updateDevice = jest.fn();

    await switchToBluetooth(makeHighDevice(), { updateDevice });

    expect(updateDevice).toHaveBeenLastCalledWith('device-1', failedBluetooth('requesting'));
    expect(connectDeviceMock).not.toHaveBeenCalled();
  });

  it('marks the switch failed when the POST itself throws', async () => {
    postBluetoothMock.mockRejectedValue(new Error('network down'));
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

    expect(postBluetoothMock).toHaveBeenCalledWith(undefined);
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

    expect(sleepMock).toHaveBeenCalledWith('http://192.168.1.50');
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
