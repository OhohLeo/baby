import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import * as ble from '@/services/ble';
import { BLE_HEARTBEAT_INTERVAL_MS } from '@/constants/ble';
import type { Device } from '@/types/device';
import { useDeviceBleSession } from '@/hooks/useDeviceBleSession';

// Mock the BLE service surface the hook depends on. `BleLinkDeadError` must be
// a real class here — the hook discriminates dead-link PING failures with
// `instanceof ble.BleLinkDeadError`.
jest.mock('@/services/ble', () => {
  class BleLinkDeadError extends Error {}
  return {
    __esModule: true,
    BleLinkDeadError,
    writePing: jest.fn().mockResolvedValue(undefined),
    subscribeDisconnect: jest.fn().mockReturnValue({ remove: jest.fn() }),
    subscribeStatusTokens: jest.fn().mockReturnValue({
      remove: jest.fn(),
      ready: Promise.resolve(),
    }),
    stopLogStreaming: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn().mockResolvedValue(undefined),
    queryStatus: jest.fn().mockResolvedValue(undefined),
    getPref: jest.fn().mockResolvedValue(undefined),
  };
});

jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchStatus: jest.fn().mockResolvedValue({
    mode: 'STA',
    current_transport: 'wifi_sta',
    provisioning_strategy: 'rejoin_first',
    storage_free: 0,
  }),
}));

// Stub the locale hook with a deterministic translator.
jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => ({
    t: (key: string) => (key === 'sleep.notification' ? 'ESP32 entering Deep Sleep mode' : key),
    locale: 'en',
    setLocale: jest.fn(),
  }),
}));

// Mock the notifications store with a per-test captured push action. Variable
// name MUST begin with `mock` so jest's babel-jest hoist guard allows the
// reference inside the `jest.mock` factory (the factory is hoisted above the
// const initializer but is only invoked at module-import time, by which point
// `mockPush` is initialized).
const mockPush = jest.fn();
jest.mock('@/stores/notifications-store', () => ({
  useNotificationsStore: (selector: (state: { push: jest.Mock }) => unknown) =>
    selector({ push: mockPush }),
}));

const mockSetLatestPhotoId = jest.fn();
jest.mock('@/stores/photos-store', () => ({
  usePhotosStore: (selector: (state: { setLatestPhotoId: jest.Mock }) => unknown) =>
    selector({ setLatestPhotoId: mockSetLatestPhotoId }),
}));

type BleMock = {
  BleLinkDeadError: new (message?: string) => Error;
  writePing: jest.Mock;
  subscribeDisconnect: jest.Mock;
  subscribeStatusTokens: jest.Mock;
  stopLogStreaming: jest.Mock;
  disconnect: jest.Mock;
  queryStatus: jest.Mock;
  getPref: jest.Mock;
};
const bleMock = ble as unknown as BleMock;

interface HookProps {
  device: Device | null;
  updateDevice: jest.Mock;
}

function makeDevice(overrides: Partial<Device> = {}): Device {
  return {
    id: 'device-1',
    name: 'ESP32-sleep-test',
    short: 'esp32',
    type: 'Generic ESP32',
    icon: 'memory',
    transport: 'bluetooth',
    connected: true,
    btState: 'connected',
    wifiState: 'disconnected',
    paired: true,
    ...overrides,
  };
}

function renderSession(props: HookProps) {
  return renderHook((p: HookProps) => useDeviceBleSession(p.device, p.updateDevice), {
    initialProps: props,
  });
}

// `AppState` is provided by `jest.setup.ts` as `addEventListener: jest.fn()`
// returning `{ remove: jest.fn() }`. Each test reads the most recent 'change'
// handler off the mock so it can drive foreground/background transitions.
type AppStateMock = {
  currentState: string;
  addEventListener: jest.Mock;
};
const appStateMock = AppState as unknown as AppStateMock;

function emitAppState(next: string): void {
  const changeCalls = appStateMock.addEventListener.mock.calls.filter((c) => c[0] === 'change');
  const handler = changeCalls[changeCalls.length - 1]?.[1] as ((s: string) => void) | undefined;
  if (!handler) {
    throw new Error('no AppState change listener registered');
  }
  act(() => {
    handler(next);
  });
}

function captureCallback(mock: jest.Mock, label: string): (arg?: string) => void {
  const calls = mock.mock.calls;
  const cb = calls[calls.length - 1]?.[1] as ((arg?: string) => void) | undefined;
  if (typeof cb !== 'function') {
    throw new Error(`no ${label} callback registered`);
  }
  return cb;
}

/** Emit a Status token through the hook's `subscribeStatusTokens` callback. */
function emitStatusToken(token: string): () => void {
  const onToken = captureCallback(bleMock.subscribeStatusTokens, 'subscribeStatusTokens');
  return () => onToken(token);
}

/**
 * Drive a session to "the link demonstrably works": the device answers our
 * CCCD subscribe with LINK_READY. Without this a drop is a failed connection,
 * not sleep.
 */
function proveLink(): void {
  act(() => {
    emitStatusToken('LINK_READY')();
  });
}

const SLEEPING_UPDATE = {
  btState: 'sleeping',
  connected: false,
  paired: false,
  ip: undefined,
  wifiState: 'disconnected',
  currentTransport: 'idle',
  httpRetrying: false,
};

// Fire a captured BLE callback and flush the async teardown IIFE
// (stopLogStreaming + disconnect).
async function fireAndFlush(cb: () => void): Promise<void> {
  await act(async () => {
    cb();
    await Promise.resolve();
    await Promise.resolve();
  });
}

// The common shape of every sleep transition: state flip + NotificationCenter
// entry + local disconnect bookkeeping.
function expectSleepTransition(updateDevice: jest.Mock): void {
  expect(updateDevice).toHaveBeenCalledWith('device-1', SLEEPING_UPDATE);
  expect(mockPush).toHaveBeenCalledWith('sleeping', 'ESP32 entering Deep Sleep mode');
  expect(bleMock.disconnect).toHaveBeenCalledWith('device-1');
}

// The heartbeat must have stopped: advancing well past the cadence leaves the
// PING count unchanged.
function expectPollingStopped(expectedPings: number): void {
  act(() => {
    jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 5);
  });
  expect(bleMock.writePing).toHaveBeenCalledTimes(expectedPings);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  appStateMock.currentState = 'active';
  bleMock.writePing.mockResolvedValue(undefined);
  bleMock.subscribeDisconnect.mockReturnValue({ remove: jest.fn() });
  bleMock.subscribeStatusTokens.mockReturnValue({
    remove: jest.fn(),
    ready: Promise.resolve(),
  });
  bleMock.stopLogStreaming.mockResolvedValue(undefined);
  bleMock.disconnect.mockResolvedValue(undefined);
  bleMock.queryStatus.mockResolvedValue(undefined);
  bleMock.getPref.mockResolvedValue(undefined);
  mockSetLatestPhotoId.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useDeviceBleSession — heartbeat', () => {
  it('starts the interval on connected+active and writes PING after the cadence', () => {
    renderSession({ device: makeDevice(), updateDevice: jest.fn() });

    expect(bleMock.subscribeDisconnect).toHaveBeenCalledWith('device-1', expect.any(Function));
    expect(bleMock.subscribeStatusTokens).toHaveBeenCalledWith('device-1', expect.any(Function));
    expect(bleMock.queryStatus).toHaveBeenCalledWith('device-1');
    expect(bleMock.getPref).toHaveBeenCalledWith('device-1');
    expect(bleMock.writePing).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
  });

  it('does nothing while btState is not connected', () => {
    renderSession({
      device: makeDevice({ btState: 'connecting' }),
      updateDevice: jest.fn(),
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 3);
    });
    expect(bleMock.writePing).not.toHaveBeenCalled();
    expect(bleMock.subscribeDisconnect).not.toHaveBeenCalled();
    expect(bleMock.subscribeStatusTokens).not.toHaveBeenCalled();
  });

  it.each(['sleeping', 'disconnected'] as const)(
    'clears the interval when btState flips to %s',
    (nextState) => {
      const updateDevice = jest.fn();
      const { rerender } = renderSession({ device: makeDevice(), updateDevice });

      act(() => {
        jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
      });
      expect(bleMock.writePing).toHaveBeenCalledTimes(1);

      rerender({
        device: makeDevice({ btState: nextState, connected: false, paired: false }),
        updateDevice,
      });

      act(() => {
        jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 3);
      });
      expect(bleMock.writePing).toHaveBeenCalledTimes(1);
    },
  );

  it('clears the interval on background and restarts on active without a double interval', () => {
    renderSession({ device: makeDevice(), updateDevice: jest.fn() });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    emitAppState('background');
    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 5);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    emitAppState('active');
    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(2);
  });

  it('warns on a transient writePing failure and keeps the interval running', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    bleMock.writePing.mockRejectedValueOnce(new Error('transient BLE write'));
    const updateDevice = jest.fn();

    renderSession({ device: makeDevice(), updateDevice });

    await act(async () => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    expect(updateDevice).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(2);

    warn.mockRestore();
  });
});

describe('useDeviceBleSession — sleep transitions', () => {
  it('on GOING_TO_SLEEP: flips btState, records a notification, and tears down the BLE link', async () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    await fireAndFlush(emitStatusToken('GOING_TO_SLEEP'));

    expectSleepTransition(updateDevice);
    // Same teardown order as `DevicesList.handleDisconnect`: STOP opcode first,
    // then disconnect. Both best-effort.
    expect(bleMock.stopLogStreaming).toHaveBeenCalledWith('device-1');
    // `jest`'s built-in matchers don't include `toHaveBeenCalledAfter`; the
    // invocationCallOrder array is the supported way to assert call ordering.
    expect(bleMock.stopLogStreaming.mock.invocationCallOrder[0]).toBeLessThan(
      bleMock.disconnect.mock.invocationCallOrder[0],
    );

    // Heartbeat stopped eagerly — no PING after the notice.
    expectPollingStopped(0);
  });

  it('on a dead-link writePing: flips to sleeping, records a notification, stops polling', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    bleMock.writePing.mockRejectedValueOnce(
      new bleMock.BleLinkDeadError('GATT Server is disconnected'),
    );
    const updateDevice = jest.fn();

    renderSession({ device: makeDevice(), updateDevice });
    proveLink();

    await fireAndFlush(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });

    expectSleepTransition(updateDevice);
    // link-lost path: no STOP opcode on a dead link, but the local disconnect
    // bookkeeping still runs.
    expect(bleMock.stopLogStreaming).not.toHaveBeenCalled();
    expectPollingStopped(1);

    warn.mockRestore();
  });

  it('on the disconnect event: flips to sleeping and stops polling', async () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });
    proveLink();

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

    expectSleepTransition(updateDevice);
    expect(bleMock.stopLogStreaming).not.toHaveBeenCalled();
    expectPollingStopped(1);
  });

  it('a drop before the link carried any traffic is an error, not sleep', async () => {
    // The desktop-central failure mode: Chrome connects, the OS stack fails to
    // authenticate, and the peripheral tears the link down ~180 ms later while
    // staying awake and advertising. Painting Zzz there would be a lie.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      btState: 'error',
      connected: false,
      paired: false,
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'idle',
      httpRetrying: false,
    });
    // No history entry: a central retrying in a loop would bury the panel.
    expect(mockPush).not.toHaveBeenCalled();
    // The local link is still released so the next connect starts clean.
    expect(bleMock.disconnect).toHaveBeenCalledWith('device-1');
    expectPollingStopped(0);

    warn.mockRestore();
  });

  it('GOING_TO_SLEEP means sleep even when the link never carried traffic', async () => {
    // The token is the device speaking for itself — it needs no corroboration.
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    await fireAndFlush(emitStatusToken('GOING_TO_SLEEP'));

    expectSleepTransition(updateDevice);
  });

  it('a PING that lands proves the link on its own', async () => {
    // No Status token ever arrives (e.g. the CCCD subscribe was refused), but a
    // write that succeeded is proof enough that the link worked.
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    await act(async () => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

    expectSleepTransition(updateDevice);
  });

  it('singleton: a second GOING_TO_SLEEP racing the re-render is a no-op', async () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    const cb = emitStatusToken('GOING_TO_SLEEP');
    await fireAndFlush(cb);
    await fireAndFlush(cb);

    expect(updateDevice).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(bleMock.disconnect).toHaveBeenCalledTimes(1);
    expect(bleMock.stopLogStreaming).toHaveBeenCalledTimes(1);
  });

  it('a disconnect event after a user-initiated disconnect does NOT flip to sleeping', async () => {
    const updateDevice = jest.fn();
    const { rerender } = renderSession({ device: makeDevice(), updateDevice });

    const disconnectCb = captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect');

    // DevicesList.handleDisconnect flips btState to 'disconnected' before
    // calling ble.disconnect; the disconnect event then arrives late.
    rerender({
      device: makeDevice({ btState: 'disconnected', connected: false, paired: false }),
      updateDevice,
    });

    await fireAndFlush(disconnectCb);

    expect(updateDevice).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('re-runs the subscription when btState transitions from connected to sleeping', async () => {
    const updateDevice = jest.fn();
    const { rerender } = renderSession({ device: makeDevice(), updateDevice });

    expect(bleMock.subscribeStatusTokens).toHaveBeenCalledTimes(1);
    const cb = emitStatusToken('GOING_TO_SLEEP');
    await fireAndFlush(cb);

    // Simulate the parent's reaction: flip btState to 'sleeping'. The effect's
    // deps re-run, tearing down the old subscription and returning early the
    // second time around (no subscription installed).
    rerender({
      device: makeDevice({ btState: 'sleeping', connected: false, paired: false }),
      updateDevice,
    });

    expect(bleMock.subscribeStatusTokens).toHaveBeenCalledTimes(1);
  });

  it('tears down its subscriptions on unmount', () => {
    const disconnectSub = { remove: jest.fn() };
    const goingToSleepSub = { remove: jest.fn() };
    bleMock.subscribeDisconnect.mockReturnValueOnce(disconnectSub);
    bleMock.subscribeStatusTokens.mockReturnValueOnce(goingToSleepSub);

    const { unmount } = renderSession({ device: makeDevice(), updateDevice: jest.fn() });
    unmount();

    expect(disconnectSub.remove).toHaveBeenCalledTimes(1);
    expect(goingToSleepSub.remove).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 5);
    });
    expect(bleMock.writePing).not.toHaveBeenCalled();
  });
});

describe('useDeviceBleSession — v2 TRANSPORT / PREF', () => {
  it('maps TRANSPORT:idle onto currentTransport + wifiState', () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('TRANSPORT:idle')();
    });

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      currentTransport: 'idle',
      wifiState: 'disconnected',
    });
  });

  it('maps TRANSPORT:wifi_sta onto currentTransport without wifiState connected', () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('TRANSPORT:wifi_sta')();
    });

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      currentTransport: 'wifi_sta',
    });
  });

  it('stores PREF:scan_first as provisioningStrategy', () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('PREF:scan_first')();
    });

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      provisioningStrategy: 'scan_first',
    });
  });
});

describe('useDeviceBleSession — photo tokens', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSetLatestPhotoId.mockClear();
  });

  it('PHOTO:42 pushes a photo notification and persists the latest id', () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('PHOTO:42')();
    });

    expect(mockSetLatestPhotoId).toHaveBeenCalledWith('device-1', 42);
    expect(mockPush).toHaveBeenCalledWith('photo', 'photos.notification');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('PHOTO_FAILED pushes nothing and leaves the store untouched', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('PHOTO_FAILED')();
    });

    expect(mockSetLatestPhotoId).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('PHOTO:42 proves the link so a later drop yields sleeping', async () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('PHOTO:42')();
    });

    const onDisconnect = captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect');
    await fireAndFlush(() => {
      onDisconnect();
    });

    expect(updateDevice).toHaveBeenCalledWith('device-1', SLEEPING_UPDATE);
  });
});
