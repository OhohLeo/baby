import { act, renderHook } from '@testing-library/react-native';
// `AppState` is provided by `jest.setup.ts` as `addEventListener: jest.fn()`
// returning `{ remove: jest.fn() }`; `emitAppState` drives the most recently
// registered 'change' handler. Shared with `useSoftApJoin.test.ts` — jscpd is a
// hard gate and this pump is identical in both.
import { appStateMock, emitAppState, makeDevice as makeBaseDevice } from '@/__tests__/test-support';
import * as ble from '@/services/ble';
import * as networkBinding from '@/services/network-binding';
import { BLE_HEARTBEAT_INTERVAL_MS } from '@/constants/ble';
import type { Device } from '@/types/device';
import { useDeviceBleSession } from '@/hooks/useDeviceBleSession';

jest.mock('@/services/network-binding', () => ({
  __esModule: true,
  releaseLocalNetwork: jest.fn().mockResolvedValue(undefined),
}));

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
  };
});

// NO '@/services/http' mock: the hook's former HTTP `fetchStatus` sync effect
// is deliberately GONE (exclusive-energy-modes — a BLE session never coexists
// with a reachable HTTP surface), and with it went the import. If this suite
// ever needs that mock again, the exclusivity invariant has regressed.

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
};
const bleMock = ble as unknown as BleMock;
const networkBindingMock = networkBinding as unknown as { releaseLocalNetwork: jest.Mock };

interface HookProps {
  device: Device | null;
  updateDevice: jest.Mock;
}

function makeDevice(overrides: Partial<Device> = {}): Device {
  return makeBaseDevice({ name: 'ESP32-sleep-test', short: 'esp32', ...overrides });
}

function renderSession(props: HookProps) {
  return renderHook((p: HookProps) => useDeviceBleSession(p.device, p.updateDevice), {
    initialProps: props,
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

describe('useDeviceBleSession — wifi_ap BLE hand-off (connection model)', () => {
  // Once on `wifi_ap` the firmware fully tears BLE down after the app is
  // provably joined + served one HTTP request, to save power. That drop must
  // read as silent/expected, not as a fault — `useSoftApJoin` owns the Wi-Fi
  // side of the device from here.
  function makeApDevice(overrides: Partial<Device> = {}): Device {
    return makeDevice({
      currentTransport: 'wifi_ap',
      ip: '192.168.4.1',
      wifiState: 'connected',
      ...overrides,
    });
  }

  it('a disconnect while on wifi_ap only flips the BLE fields — no wipe, no unbind, no notification', async () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeApDevice(), updateDevice });
    proveLink();

    await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      btState: 'disconnected',
      connected: false,
      paired: false,
    });
    // Not the sleeping/error shape — ip/wifiState/currentTransport survive.
    expect(updateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ currentTransport: 'idle' }),
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(networkBindingMock.releaseLocalNetwork).not.toHaveBeenCalled();
    expect(bleMock.disconnect).not.toHaveBeenCalled();
    expectPollingStopped(0);
  });

  it('a link-dead writePing while on wifi_ap is silent too', async () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeApDevice(), updateDevice });

    bleMock.writePing.mockRejectedValueOnce(new bleMock.BleLinkDeadError('dead'));
    await act(async () => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      btState: 'disconnected',
      connected: false,
      paired: false,
    });
    expect(networkBindingMock.releaseLocalNetwork).not.toHaveBeenCalled();
  });

  it('GOING_TO_SLEEP while on wifi_ap is a real sleep — the exception is link-lost only', async () => {
    const updateDevice = jest.fn();
    renderSession({ device: makeApDevice(), updateDevice });

    await fireAndFlush(emitStatusToken('GOING_TO_SLEEP'));

    expectSleepTransition(updateDevice);
    expect(networkBindingMock.releaseLocalNetwork).toHaveBeenCalled();
  });

  it('a disconnect while off wifi_ap keeps the normal sleeping/error behavior', async () => {
    // Regression guard for the `isSoftApRef` gate itself: a plain BLE device
    // (never on wifi_ap) must still unbind/wipe/notify as before.
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });
    proveLink();

    await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

    expectSleepTransition(updateDevice);
    expect(networkBindingMock.releaseLocalNetwork).toHaveBeenCalled();
  });
});

describe('useDeviceBleSession — expected BLE teardown (exclusive connection modes)', () => {
  // Generalisation of the wifi_ap hand-off: the firmware tears BLE down on
  // EVERY Wi-Fi bring-up, so a link-lost must be silent whenever a Bluetooth→Wi-Fi
  // switch is in flight or Wi-Fi mode is already established — including the STA
  // path, where `currentTransport` never passes through `wifi_ap` at all.
  const highSwitching: Partial<Device> = {
    connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'bringUp' },
  };

  it.each([
    ['Wi-Fi mode is established', { connectionMode: 'wifi_network' } as Partial<Device>],
    ['a Wi-Fi switch is in flight', highSwitching],
  ])(
    'a disconnect while %s only flips the BLE fields — no wipe, no notification',
    async (_label, overrides) => {
      const updateDevice = jest.fn();
      renderSession({ device: makeDevice(overrides), updateDevice });
      proveLink();

      await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

      expect(updateDevice).toHaveBeenCalledWith('device-1', {
        btState: 'disconnected',
        connected: false,
        paired: false,
      });
      expect(updateDevice).not.toHaveBeenCalledWith(
        'device-1',
        expect.objectContaining({ currentTransport: 'idle' }),
      );
      expect(mockPush).not.toHaveBeenCalled();
      expect(networkBindingMock.releaseLocalNetwork).not.toHaveBeenCalled();
    },
  );

  it('a FAILED Wi-Fi switch does not silence the drop — the device reverted to Bluetooth', async () => {
    // Only the 'switching' window (and established Wi-Fi mode) expects the teardown.
    // After SWITCH_FAILED the device is back on BLE per contract, so a later
    // drop is a real event again (here: a proven link ⇒ sleeping).
    const updateDevice = jest.fn();
    renderSession({
      device: makeDevice({
        connectionSwitch: { target: 'wifi_network', state: 'failed', step: 'bringUp' },
      }),
      updateDevice,
    });
    proveLink();

    await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

    expectSleepTransition(updateDevice);
  });

  it('a Bluetooth switch in flight does not silence the drop either', async () => {
    // Wi-Fi→Bluetooth runs over HTTP; BLE is being brought UP, not torn down — a
    // drop during it is not the expected-teardown case.
    const updateDevice = jest.fn();
    renderSession({
      device: makeDevice({
        connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'bringUp' },
      }),
      updateDevice,
    });
    proveLink();

    await fireAndFlush(captureCallback(bleMock.subscribeDisconnect, 'subscribeDisconnect'));

    expectSleepTransition(updateDevice);
  });
});

describe('useDeviceBleSession — v2 TRANSPORT', () => {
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

  it('ignores the retired boot-policy token', () => {
    // The app no longer has a say in the device's boot Wi-Fi policy; the
    // firmware still owns one, so its token must be dropped, not crash.
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('PREF:scan_first')();
    });

    expect(updateDevice).not.toHaveBeenCalled();
  });

  it('mirrors SWITCHING: / SWITCH_FAILED: tokens into connectionSwitch', () => {
    // The device's own switch progress (SWITCH:wifi acked over BLE) drives the
    // same `connectionSwitch` field the picker and the blinking glyph read — the
    // full kind→target matrix is covered in wifi-provisioning.test.ts.
    const updateDevice = jest.fn();
    renderSession({ device: makeDevice(), updateDevice });

    act(() => {
      emitStatusToken('SWITCHING:wifi')();
    });
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'bringUp' },
    });

    act(() => {
      emitStatusToken('SWITCH_FAILED:wifi')();
    });
    // …and a device-reported failure lands on the connection modal's failure
    // surface exactly like an app-side one.
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      connectionSwitch: { target: 'wifi_network', state: 'failed', step: 'bringUp' },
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
