import { act, renderHook } from '@testing-library/react-native';
import { appStateMock, emitAppState, makeDevice as makeBaseDevice } from '@/__tests__/test-support';
import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  SOFTAP_BLE_RECONNECT_DELAY_MS,
  SOFTAP_HEALTH_RETRY_DELAYS_MS,
  SOFTAP_HEALTH_TIMEOUTS_MS,
  SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS,
  SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS,
  SOFTAP_JOINED_HEALTH_TIMEOUTS_MS,
  SOFTAP_JOIN_TIMEOUT_MS,
  SOFTAP_JOIN_UNAVAILABLE_RETRIES,
  SOFTAP_JOIN_UNAVAILABLE_RETRY_DELAY_MS,
  SOFTAP_PASSWORD,
  SOFTAP_SSID,
  SOFTAP_STATUS_POLL_INTERVAL_MS,
  SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES,
} from '@/constants/ble';
import * as networkBinding from '@/services/network-binding';
import { fetchHealth, fetchStatus, postBluetooth } from '@/services/http';
import type { Device } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';
import { requestSoftApRejoin, useSoftApJoin } from '@/hooks/useSoftApJoin';

jest.mock('@/services/network-binding', () => ({
  __esModule: true,
  isLocalNetworkJoinSupported: jest.fn(() => true),
  ensureJoinPermission: jest.fn(async () => true),
  joinLocalNetwork: jest.fn(async () => ({ kind: 'joined', ssid: 'baby' })),
  releaseLocalNetwork: jest.fn(async () => undefined),
  joinedSsid: jest.fn(() => 'baby'),
  addNetworkLostListener: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchHealth: jest.fn(async () => true),
  fetchStatus: jest.fn(async () => ({
    mode: 'AP',
    current_transport: 'wifi_ap',
    storage_free: 1024,
  })),
  postBluetooth: jest.fn(async () => ({ kind: 'switching', transport: 'ble' })),
}));

// `@/utils/connect-device` transitively imports `@/services/ble` →
// `react-native-ble-plx`, which explodes under `testEnvironment: 'node'` (no
// native module). Mocked wholesale so the BLE-reconnect nudge is assertable
// without ever touching the real BLE stack.
jest.mock('@/utils/connect-device', () => ({
  __esModule: true,
  connectDevice: jest.fn(async () => undefined),
}));

type BindingMock = {
  isLocalNetworkJoinSupported: jest.Mock;
  ensureJoinPermission: jest.Mock;
  joinLocalNetwork: jest.Mock;
  releaseLocalNetwork: jest.Mock;
  joinedSsid: jest.Mock;
  addNetworkLostListener: jest.Mock;
};
const binding = networkBinding as unknown as BindingMock;
const healthMock = fetchHealth as unknown as jest.Mock;
const statusMock = fetchStatus as unknown as jest.Mock;
const postBluetoothMock = postBluetooth as unknown as jest.Mock;
const connectDeviceMock = connectDevice as unknown as jest.Mock;

const DEVICE_IP = '192.168.4.1';
const DEVICE_URL = `http://${DEVICE_IP}`;
/** Must match `SOFTAP_REJOIN_MAX` in the hook. */
const REJOIN_MAX = 3;

const AP_STATUS = {
  mode: 'AP',
  current_transport: 'wifi_ap',
  storage_free: 1024,
};

function makeDevice(overrides: Partial<Device> = {}): Device {
  return makeBaseDevice({
    wifiState: 'connected',
    ip: DEVICE_IP,
    currentTransport: 'wifi_ap',
    ...overrides,
  });
}

/**
 * The full not-silent fallback patch (exclusive-energy-modes):
 * `softApLostUpdate()` — which now carries `connectionMode: 'bluetooth'` (back on BLE IS
 * Bluetooth mode) — plus the `connectionSwitch: failed(high)` marker that keeps the
 * connection modal open on its failure surface ("offer to switch back"
 * affordance, plus the retry/manual routes). The failure marker carries the
 * row that broke: the AP vanished while the join was still the live step.
 */
const FALLBACK_TO_BLE_UPDATE = {
  ip: undefined,
  wifiState: 'disconnected',
  currentTransport: 'ble',
  httpRetrying: false,
  apJoinState: undefined,
  connectionMode: 'bluetooth',
  connectionSwitch: { target: 'wifi_direct', state: 'failed', step: 'joining' },
};

interface HookProps {
  device: Device | null;
  updateDevice: jest.Mock;
}

/** Flush the hook's async chain (permission → join → health → status). */
async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
  });
}

/** Mount the hook on a device already on `wifi_ap`, and settle the first join. */
async function mountJoin(overrides: Partial<Device> = {}) {
  const updateDevice = jest.fn();
  const view = renderHook((p: HookProps) => useSoftApJoin(p.device, p.updateDevice), {
    initialProps: { device: makeDevice(overrides), updateDevice },
  });
  await flush();
  return { ...view, updateDevice };
}

/** All `apJoinState` values written for the device, in order. */
function joinStates(updateDevice: jest.Mock): unknown[] {
  return updateDevice.mock.calls
    .filter((call) => 'apJoinState' in (call[1] as object))
    .map((call) => (call[1] as { apJoinState: unknown }).apJoinState);
}

function lastNetworkLostListener(): () => void {
  const calls = binding.addNetworkLostListener.mock.calls;
  const listener = calls[calls.length - 1]?.[0] as (() => void) | undefined;
  if (!listener) {
    throw new Error('no onNetworkLost listener registered');
  }
  return listener;
}

/**
 * Fire `onNetworkLost` one more time than the budget allows, with the health
 * verify FAILING throughout. The budget bounds CONSECUTIVE failures — a
 * verified re-join resets it (see the budget-reset test) — so exhausting it
 * requires the re-joins to keep not proving the link.
 */
async function overrunRejoinBudget(): Promise<void> {
  healthMock.mockResolvedValue(false);
  const onLost = lastNetworkLostListener();
  for (let i = 0; i <= REJOIN_MAX; i++) {
    act(() => {
      onLost();
    });
    await flush();
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  appStateMock.currentState = 'active';
  appStateMock.addEventListener.mockReturnValue({ remove: jest.fn() });
  binding.isLocalNetworkJoinSupported.mockReturnValue(true);
  binding.ensureJoinPermission.mockResolvedValue(true);
  binding.joinLocalNetwork.mockResolvedValue({ kind: 'joined', ssid: SOFTAP_SSID });
  binding.releaseLocalNetwork.mockResolvedValue(undefined);
  binding.joinedSsid.mockReturnValue(SOFTAP_SSID);
  binding.addNetworkLostListener.mockReturnValue({ remove: jest.fn() });
  healthMock.mockResolvedValue(true);
  statusMock.mockResolvedValue(AP_STATUS);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useSoftApJoin — trigger', () => {
  it('joins once on the transition into wifi_ap with an IP', async () => {
    const { updateDevice } = await mountJoin();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    expect(binding.joinLocalNetwork).toHaveBeenCalledWith({
      ssid: SOFTAP_SSID,
      password: SOFTAP_PASSWORD,
      timeoutMs: SOFTAP_JOIN_TIMEOUT_MS,
    });
    expect(joinStates(updateDevice)).toEqual(['joining', 'joined']);
  });

  it('does not re-join when the Device object identity changes', async () => {
    // `updateDevice` rebuilds the Device on every patch — including the patches
    // this hook makes itself. Keying the effect on identity would make it release
    // and re-join in a loop.
    const { rerender, updateDevice } = await mountJoin();

    rerender({ device: makeDevice({ apJoinState: 'joined' }), updateDevice });
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    expect(binding.releaseLocalNetwork).not.toHaveBeenCalled();
  });

  it.each([
    ['transport is not wifi_ap', { currentTransport: 'wifi_sta' as const }],
    ['there is no IP yet', { ip: undefined }],
    // NOT `btState` — see "useSoftApJoin — BLE is not a gate" below: the join
    // deliberately does not require live BLE under the current connection model.
  ])('does nothing while %s', async (_label, overrides) => {
    const { updateDevice } = await mountJoin(overrides);

    expect(binding.joinLocalNetwork).not.toHaveBeenCalled();
    expect(updateDevice).not.toHaveBeenCalled();
  });
});

describe('useSoftApJoin — health budgets', () => {
  it('uses the SHORT budget after a clean join', async () => {
    // `onAvailable` already fired, so the only remaining wait is the ESP32's HTTP
    // bring-up — there is no human in this loop.
    await mountJoin();

    expect(healthMock).toHaveBeenCalledWith(
      DEVICE_URL,
      expect.objectContaining({
        timeoutsMs: SOFTAP_JOINED_HEALTH_TIMEOUTS_MS,
        retryDelaysMs: SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS,
      }),
    );
  });

  it('still probes health with the LONG budget when the join was declined', async () => {
    // The manual fallback is a real path, not a dead end: the user may join from
    // OS settings while these retries run, so the ~55 s budget still applies.
    // A terminal kind (not 'unavailable', which now retries — see the
    // "unavailable retries" describe block below) so this settles in one attempt.
    binding.joinLocalNetwork.mockResolvedValueOnce({ kind: 'permission' });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin();

    expect(joinStates(updateDevice)).toEqual(['joining', 'manual']);
    expect(healthMock).toHaveBeenCalledWith(
      DEVICE_URL,
      expect.objectContaining({
        timeoutsMs: SOFTAP_HEALTH_TIMEOUTS_MS,
        retryDelaysMs: SOFTAP_HEALTH_RETRY_DELAYS_MS,
      }),
    );
    warn.mockRestore();
  });

  it('goes to unsupported with the long budget where there is no programmatic join', async () => {
    binding.isLocalNetworkJoinSupported.mockReturnValue(false);

    const { updateDevice } = await mountJoin();

    expect(joinStates(updateDevice)).toEqual(['joining', 'unsupported']);
    expect(binding.joinLocalNetwork).not.toHaveBeenCalled();
    expect(healthMock).toHaveBeenCalledWith(
      DEVICE_URL,
      expect.objectContaining({ timeoutsMs: SOFTAP_HEALTH_TIMEOUTS_MS }),
    );
  });

  it('falls back to manual when the runtime permission is refused', async () => {
    binding.ensureJoinPermission.mockResolvedValue(false);

    const { updateDevice } = await mountJoin();

    expect(joinStates(updateDevice)).toEqual(['joining', 'manual']);
    expect(binding.joinLocalNetwork).not.toHaveBeenCalled();
  });

  it('latches the AP transport, flips Wi-Fi mode, and syncs /status once health passes', async () => {
    const { updateDevice } = await mountJoin();

    // `connectedDeviceUpdate(ip,'ap')` + `connectionModeWifiUpdate()` in ONE patch:
    // proven reachability over the AP means the device IS Wi-Fi mode, any
    // in-flight switch is resolved, and the stale BLE-connected paint drops
    // (exclusivity invariant — the firmware tore BLE down at bring-up).
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      ip: DEVICE_IP,
      connected: true,
      wifiState: 'connected',
      currentTransport: 'wifi_ap',
      connectionMode: 'wifi_direct',
      connectionSwitch: undefined,
      btState: 'disconnected',
      paired: false,
    });
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      currentTransport: 'wifi_ap',
      wifiState: 'connected',
    });
  });

  it('paints a reachability error when health fails', async () => {
    healthMock.mockResolvedValue(false);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin();

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      wifiState: 'error',
      httpRetrying: false,
    });
    expect(statusMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('useSoftApJoin — unavailable retries', () => {
  // `'unavailable'` is the outcome when the SoftAP's beacon missed the scan
  // `requestNetwork`'s picker matched against — normal for an AP the device
  // just raised. It is retried a bounded number of times before falling back
  // to `manual`; every other terminal `JoinOutcome` kind is NOT retried.

  async function advanceRetryDelay(): Promise<void> {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_JOIN_UNAVAILABLE_RETRY_DELAY_MS);
    });
    await flush();
  }

  it('retries after an unavailable outcome and joins on a later attempt', async () => {
    binding.joinLocalNetwork
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'joined', ssid: SOFTAP_SSID });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin();
    // First attempt missed the scan — still waiting on the retry delay, so no
    // 'manual' has been written and the join has not been retried yet.
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    expect(joinStates(updateDevice)).toEqual(['joining']);

    await advanceRetryDelay();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(2);
    expect(joinStates(updateDevice)).toEqual(['joining', 'joined']);
    warn.mockRestore();
  });

  it('exhausts the retry budget and falls back to manual', async () => {
    binding.joinLocalNetwork.mockResolvedValue({ kind: 'unavailable' });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin();
    for (let i = 0; i < SOFTAP_JOIN_UNAVAILABLE_RETRIES; i++) {
      await advanceRetryDelay();
    }

    // 1 initial attempt + SOFTAP_JOIN_UNAVAILABLE_RETRIES retries, then manual.
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(SOFTAP_JOIN_UNAVAILABLE_RETRIES + 1);
    expect(joinStates(updateDevice)).toEqual(['joining', 'manual']);
    warn.mockRestore();
  });

  it('does not continue the retry loop after the effect is cancelled during the delay', async () => {
    binding.joinLocalNetwork.mockResolvedValueOnce({ kind: 'unavailable' });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { unmount, updateDevice } = await mountJoin();
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);

    unmount();
    updateDevice.mockClear();

    await advanceRetryDelay();

    // No second joinLocalNetwork call, and no state written after teardown.
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    expect(updateDevice).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    ['permission', { kind: 'permission' }],
    ['wifi-off', { kind: 'wifi-off' }],
    ['failed', { kind: 'failed', message: 'boom' }],
  ] as const)('does not retry a terminal %s outcome', async (_label, outcome) => {
    binding.joinLocalNetwork.mockResolvedValueOnce(outcome);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin();

    // Settles in one attempt — no retry delay to advance.
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    expect(joinStates(updateDevice)).toEqual(['joining', 'manual']);
    warn.mockRestore();
  });
});

describe('useSoftApJoin — re-join', () => {
  it('onNetworkLost re-joins exactly once and shows the transient state', async () => {
    const { updateDevice } = await mountJoin();
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);

    const onLost = lastNetworkLostListener();
    act(() => {
      onLost();
    });
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(2);
    expect(joinStates(updateDevice)).toEqual(['joining', 'joined', 'rejoining', 'joined']);
  });

  it('bounds re-joins and falls back to BLE — the AP is presumed gone, not "ask the user to join by hand"', async () => {
    // Unlike a first join's decline (BLE guaranteed up, so 'manual' is a real
    // path), this is AFTER having been 'joined' — by the connection model, BLE may
    // already be torn down, so the fallback moves off wifi_ap instead.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { updateDevice } = await mountJoin();

    await overrunRejoinBudget();

    // 1 initial + REJOIN_MAX bounded re-joins, then no further join attempt.
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(REJOIN_MAX + 1);
    expect(joinStates(updateDevice).filter((s) => s === 'rejoining')).toHaveLength(REJOIN_MAX);
    expect(joinStates(updateDevice)).not.toContain('manual');
    expect(updateDevice).toHaveBeenCalledWith('device-1', FALLBACK_TO_BLE_UPDATE);
    warn.mockRestore();
  });

  it('nudges a BLE reconnect after falling back, once the firmware has had time to restart advertising', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { updateDevice } = await mountJoin();

    await overrunRejoinBudget();
    expect(connectDeviceMock).not.toHaveBeenCalled();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_BLE_RECONNECT_DELAY_MS);
    });

    expect(connectDeviceMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'device-1', transport: 'bluetooth' }),
      // Forced onto BLE even on a snapshot that predates the fallback patch,
      // with the U8 boot probe off — the AP that just vanished is exactly the
      // HTTP surface it would otherwise adopt as Wi-Fi.
      expect.objectContaining({ updateDevice, via: 'ble', skipBootProbe: true }),
    );
    warn.mockRestore();
  });

  it('a user-initiated retry resets the exhausted budget', async () => {
    // The bound exists to stop the app spinning on a gone AP, not to stop the
    // user asking again from the `wifi.joinAutomatically` control.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await mountJoin();
    await overrunRejoinBudget();
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(REJOIN_MAX + 1);

    act(() => {
      requestSoftApRejoin('device-1');
    });
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(REJOIN_MAX + 2);
    warn.mockRestore();
  });

  it('a retry request for an unknown device is a no-op', () => {
    expect(() => requestSoftApRejoin('nobody')).not.toThrow();
  });

  it.each([
    ['re-joins when the process is no longer bound', null, 2],
    ['does not re-join while still bound', SOFTAP_SSID, 1],
  ])('AppState active: %s', async (_label, boundSsid, expectedJoins) => {
    // Backgrounding is the documented teardown trigger for a specifier network,
    // and `joinedSsid()` is how the hook tells a real teardown from a plain
    // foreground/background bounce.
    const { rerender, updateDevice } = await mountJoin();

    rerender({ device: makeDevice({ apJoinState: 'joined' }), updateDevice });
    binding.joinedSsid.mockReturnValue(boundSsid);
    emitAppState('active');
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(expectedJoins);
  });
});

describe('useSoftApJoin — BLE is not a gate (connection model)', () => {
  it('holds the binding through a BLE drop while still on wifi_ap', async () => {
    const { rerender, updateDevice } = await mountJoin();

    rerender({
      device: makeDevice({ apJoinState: 'joined', btState: 'disconnected' }),
      updateDevice,
    });
    await flush();

    expect(binding.releaseLocalNetwork).not.toHaveBeenCalled();
  });

  it('joins even when btState is not connected — the join no longer requires live BLE', async () => {
    const { updateDevice } = await mountJoin({ btState: 'disconnected' });

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    expect(joinStates(updateDevice)).toContain('joined');
  });
});

describe('useSoftApJoin — release', () => {
  it('releases when the transport leaves wifi_ap', async () => {
    const { rerender, updateDevice } = await mountJoin();

    rerender({ device: makeDevice({ currentTransport: 'ble' as const }), updateDevice });

    expect(binding.releaseLocalNetwork).toHaveBeenCalledTimes(1);
  });

  it('releases and unsubscribes on unmount', async () => {
    const remove = jest.fn();
    binding.addNetworkLostListener.mockReturnValue({ remove });
    const appStateRemove = jest.fn();
    appStateMock.addEventListener.mockReturnValue({ remove: appStateRemove });

    const { unmount } = await mountJoin();
    unmount();

    expect(binding.releaseLocalNetwork).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(appStateRemove).toHaveBeenCalledTimes(1);
  });

  it('stops writing device state after release', async () => {
    let resolveHealth: (value: boolean) => void = () => undefined;
    healthMock.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveHealth = resolve;
      }),
    );

    const { unmount, updateDevice } = await mountJoin();
    unmount();
    updateDevice.mockClear();

    await act(async () => {
      resolveHealth(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(updateDevice).not.toHaveBeenCalled();
  });
});

describe('useSoftApJoin — status poll', () => {
  // Every poll that lands resets the firmware's SOFTAP_IDLE_TIMEOUT_MS
  // deadline, so it must run ONLY while joined AND foregrounded — see the
  // constant's doc comment in constants/ble.ts.

  it('polls /status on the interval once joined and foregrounded', async () => {
    await mountJoin();
    const callsAfterJoin = statusMock.mock.calls.length;

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS);
    });

    expect(statusMock.mock.calls.length).toBe(callsAfterJoin + 1);
  });

  it('does not poll when the join never reaches "joined" (manual fallback)', async () => {
    binding.ensureJoinPermission.mockResolvedValue(false);
    await mountJoin();
    const calls = statusMock.mock.calls.length;

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS * 2);
    });

    expect(statusMock.mock.calls.length).toBe(calls);
  });

  it('stops polling on background and resumes on foreground', async () => {
    await mountJoin();
    const callsAfterJoin = statusMock.mock.calls.length;

    emitAppState('background');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS * 3);
    });
    // Backgrounded: no new polls, however long the interval is advanced — this
    // is what lets the firmware's idle timeout ever actually fire.
    expect(statusMock.mock.calls.length).toBe(callsAfterJoin);

    emitAppState('active');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS);
    });
    expect(statusMock.mock.calls.length).toBeGreaterThan(callsAfterJoin);
  });

  it('stops polling on unmount', async () => {
    const { unmount } = await mountJoin();
    const callsAfterJoin = statusMock.mock.calls.length;

    unmount();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS * 3);
    });

    expect(statusMock.mock.calls.length).toBe(callsAfterJoin);
  });

  it('a single poll miss does not fall back to BLE', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { updateDevice } = await mountJoin();
    updateDevice.mockClear();
    statusMock.mockRejectedValueOnce(new Error('blip'));

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS);
    });

    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ currentTransport: 'ble' }),
    );
    warn.mockRestore();
  });

  it('falls back to BLE after consecutive poll misses', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { updateDevice } = await mountJoin();
    updateDevice.mockClear();
    statusMock.mockRejectedValue(new Error('unreachable'));

    for (let i = 0; i < SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES; i++) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS);
      });
    }

    expect(updateDevice).toHaveBeenCalledWith('device-1', FALLBACK_TO_BLE_UPDATE);

    // The poll itself must have stopped — no further /status calls once the
    // fallback has fired.
    const callsAtFallback = statusMock.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS * 3);
    });
    expect(statusMock.mock.calls.length).toBe(callsAtFallback);
    warn.mockRestore();
  });
});

describe('useSoftApJoin — connection switch interplay (exclusive-energy-modes)', () => {
  const LOW_SWITCH = {
    connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'requesting' } as const,
  };

  it('health failure reverts an in-flight Wi-Fi switch all the way back to Bluetooth', async () => {
    healthMock.mockResolvedValue(false);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin({
      connectionSwitch: { target: 'wifi_direct', state: 'switching', step: 'joining' },
    });

    // A failed switch returns the device to the mode it started in. Marking the
    // switch failed and stopping there used to leave `connectionMode` on
    // Bluetooth while every field around it still said Wi-Fi — and no live link
    // at all, because the device tore BLE down to raise the AP. The verify leg
    // is the row that broke, so that is what the modal paints.
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      ...FALLBACK_TO_BLE_UPDATE,
      connectionSwitch: { target: 'wifi_direct', state: 'failed', step: 'verifying' },
    });
    warn.mockRestore();
  });

  it('poll misses stand down during a Bluetooth switch — the AP vanishing IS the switch', async () => {
    // `POST /bluetooth` was accepted: the HTTP surface is
    // going away by contract. Counting the silence toward the AP-lost verdict
    // would clobber `switchToBluetooth`'s outcome with failed(high).
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { updateDevice } = await mountJoin(LOW_SWITCH);
    updateDevice.mockClear();
    statusMock.mockRejectedValue(new Error('expected teardown'));

    for (let i = 0; i < SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES * 2; i++) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS);
      });
    }

    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ currentTransport: 'ble' }),
    );
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ connectionSwitch: { target: 'wifi_direct', state: 'failed' } }),
    );
    warn.mockRestore();
  });

  it('a poll that still answers wifi_ap mid Bluetooth switch does not repaint the transport', async () => {
    // Coexistence window: the device keeps the AP (and `/status` → wifi_ap)
    // until the app has subscribed over BLE. Syncing that answer would flip
    // the device back onto the transport the user is leaving.
    const { updateDevice } = await mountJoin(LOW_SWITCH);
    updateDevice.mockClear();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS);
    });

    expect(statusMock).toHaveBeenCalled();
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ currentTransport: 'wifi_ap' }),
    );
  });

  it('onNetworkLost during a Bluetooth switch does not chase the deliberately-dropped AP', async () => {
    await mountJoin(LOW_SWITCH);
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);

    act(() => {
      lastNetworkLostListener()();
    });
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
  });
});

describe('useSoftApJoin — flap resilience (lost while in flight, budget reset)', () => {
  it('defers exactly one re-join for losses reported while a join is in flight', async () => {
    // A flapping AP reports `onNetworkLost` DURING the join/health window. The
    // old guard dropped those on the floor — the session ended with no retry
    // at all. Now exactly one follow-up re-join is queued, however many losses
    // land while the slot is busy.
    let resolveHealth: (value: boolean) => void = () => undefined;
    healthMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveHealth = resolve;
      }),
    );

    await mountJoin();
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);

    const onLost = lastNetworkLostListener();
    act(() => {
      onLost();
      onLost();
    });
    // Still in flight: nothing new started, nothing dropped.
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveHealth(true);
    });
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(2);
  });

  it('a verified re-join resets the failure budget — flaps with recovery never exhaust it', async () => {
    // Consent dialog, notification shade, screen-off: each severs the
    // specifier network once. Three benign flaps across a session must not
    // add up to a fallback — the budget bounds CONSECUTIVE failures only.
    const { updateDevice } = await mountJoin();
    const onLost = lastNetworkLostListener();

    for (let i = 0; i < REJOIN_MAX * 2; i++) {
      act(() => {
        onLost();
      });
      await flush();
    }

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(REJOIN_MAX * 2 + 1);
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ currentTransport: 'ble' }),
    );
  });
});

describe('useSoftApJoin — fallback ordering (release the device before the network)', () => {
  it('POSTs /bluetooth over the still-bound network BEFORE the transport flip releases it', async () => {
    // The teardown-ordering rule: after the flip the effect cleanup unbinds,
    // and 192.168.4.1 is unreachable forever. The POST is the only chance to
    // ask the device back onto BLE instead of stranding it in AP mode (BLE
    // torn down) for the full SOFTAP_IDLE_TIMEOUT_MS.
    healthMock.mockResolvedValue(false);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin({
      connectionSwitch: { target: 'wifi_direct', state: 'switching', step: 'joining' },
    });

    expect(postBluetoothMock).toHaveBeenCalledWith(
      DEVICE_URL,
      expect.objectContaining({ retryDelaysMs: [] }),
    );
    const postOrder = postBluetoothMock.mock.invocationCallOrder[0]!;
    const flipIndex = updateDevice.mock.calls.findIndex(
      (call) => (call[1] as { currentTransport?: string }).currentTransport === 'ble',
    );
    expect(flipIndex).toBeGreaterThanOrEqual(0);
    expect(postOrder).toBeLessThan(updateDevice.mock.invocationCallOrder[flipIndex]!);
    warn.mockRestore();
  });

  it('still falls back when the transport POST itself fails', async () => {
    healthMock.mockResolvedValue(false);
    postBluetoothMock.mockRejectedValue(new Error('link is actually dead'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { updateDevice } = await mountJoin({
      connectionSwitch: { target: 'wifi_direct', state: 'switching', step: 'joining' },
    });

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      ...FALLBACK_TO_BLE_UPDATE,
      connectionSwitch: { target: 'wifi_direct', state: 'failed', step: 'verifying' },
    });
    warn.mockRestore();
  });

  it('skips the transport POST when the re-join budget is exhausted — the network is already unbound', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await mountJoin();

    await overrunRejoinBudget();

    expect(postBluetoothMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('retries the BLE nudge up to ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS times', async () => {
    // One shot was never enough: the firmware needs SOFTAP_TEARDOWN_GRACE_MS +
    // BLE re-init before it advertises again, and a single failed connect left
    // the user stranded on a dead card.
    connectDeviceMock.mockRejectedValue(new Error('not advertising yet'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await mountJoin();

    await overrunRejoinBudget();
    for (let i = 0; i < ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS; i++) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(SOFTAP_BLE_RECONNECT_DELAY_MS);
      });
    }
    expect(connectDeviceMock).toHaveBeenCalledTimes(ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS);

    // The loop is bounded — no further attempts however long we wait.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_BLE_RECONNECT_DELAY_MS * 3);
    });
    expect(connectDeviceMock).toHaveBeenCalledTimes(ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS);
    warn.mockRestore();
  });

  it('stops the BLE nudge loop as soon as a connect lands', async () => {
    connectDeviceMock
      .mockRejectedValueOnce(new Error('not advertising yet'))
      .mockResolvedValue(undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await mountJoin();

    await overrunRejoinBudget();
    for (let i = 0; i < ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS + 1; i++) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(SOFTAP_BLE_RECONNECT_DELAY_MS);
      });
    }

    // 1 failure + 1 success, then the loop exits.
    expect(connectDeviceMock).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe('useSoftApJoin — verify-then-poll ordering', () => {
  it('does not start the status poll until health has verified, even after "joined"', async () => {
    // The first poll tick used to race the health probe on the same fragile
    // just-bound route, and its miss counted toward the AP-lost verdict.
    let resolveHealth: (value: boolean) => void = () => undefined;
    healthMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveHealth = resolve;
      }),
    );

    await mountJoin();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS * 2);
    });
    // Health still unresolved ⇒ no /status traffic at all (the probe's own
    // follow-up /status only runs after /health answers).
    expect(statusMock).not.toHaveBeenCalled();

    await act(async () => {
      resolveHealth(true);
    });
    await flush();
    const callsAfterVerify = statusMock.mock.calls.length;

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SOFTAP_STATUS_POLL_INTERVAL_MS);
    });
    expect(statusMock.mock.calls.length).toBe(callsAfterVerify + 1);
  });

  it('passes the attempt floor to the joined-path health probe only', async () => {
    await mountJoin();

    expect(healthMock).toHaveBeenCalledWith(
      DEVICE_URL,
      expect.objectContaining({ attemptFloorMs: SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS }),
    );

    healthMock.mockClear();
    binding.ensureJoinPermission.mockResolvedValue(false);
    const { updateDevice } = await mountJoin();
    expect(joinStates(updateDevice)).toContain('manual');
    expect(healthMock).toHaveBeenCalledWith(
      DEVICE_URL,
      expect.not.objectContaining({ attemptFloorMs: expect.anything() }),
    );
  });
});

describe('useSoftApJoin — user retry while joined', () => {
  it('re-probes health over the working binding instead of unbinding it', async () => {
    // `joinLocalNetwork` releases the current request before re-requesting —
    // a retry tapped while the network WORKS must not tear it down.
    await mountJoin();
    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    const healthCalls = healthMock.mock.calls.length;

    act(() => {
      requestSoftApRejoin('device-1');
    });
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(1);
    expect(healthMock.mock.calls.length).toBe(healthCalls + 1);
  });

  it('runs a full join on retry when the binding is gone', async () => {
    await mountJoin();
    binding.joinedSsid.mockReturnValue(null);

    act(() => {
      requestSoftApRejoin('device-1');
    });
    await flush();

    expect(binding.joinLocalNetwork).toHaveBeenCalledTimes(2);
  });
});
