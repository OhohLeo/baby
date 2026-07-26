import { act, renderHook } from '@testing-library/react-native';
import * as ble from '@/services/ble';
import type { Device } from '@/types/device';
import { useSleepStatus } from '@/hooks/useSleepStatus';

// Mock the BLE service surface the hook subscribes to.
jest.mock('@/services/ble', () => ({
  __esModule: true,
  subscribeGoingToSleep: jest.fn().mockReturnValue({ remove: jest.fn() }),
  stopLogStreaming: jest.fn().mockResolvedValue(undefined),
  disconnect: jest.fn().mockResolvedValue(undefined),
}));

// Stub the locale hook with a deterministic translator.
jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => ({
    t: (key: string) => (key === 'sleep.toast' ? 'ESP32 entering Deep Sleep mode' : key),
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

type BleMock = {
  subscribeGoingToSleep: jest.Mock;
  stopLogStreaming: jest.Mock;
  disconnect: jest.Mock;
};
const bleMock = ble as unknown as BleMock;

interface HookProps {
  device: Device | null;
  updateDevice: jest.Mock;
  onToast: jest.Mock;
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

function renderSleepHook(props: HookProps) {
  return renderHook((p: HookProps) => useSleepStatus(p.device, p.updateDevice, p.onToast), {
    initialProps: props,
  });
}

function captureSleepCallback(): () => void {
  const calls = bleMock.subscribeGoingToSleep.mock.calls;
  const cb = calls[calls.length - 1][1] as (() => void) | undefined;
  if (typeof cb !== 'function') {
    throw new Error('no subscribeGoingToSleep callback registered');
  }
  return cb;
}

beforeEach(() => {
  jest.clearAllMocks();
  bleMock.subscribeGoingToSleep.mockReturnValue({ remove: jest.fn() });
  bleMock.stopLogStreaming.mockResolvedValue(undefined);
  bleMock.disconnect.mockResolvedValue(undefined);
});

describe('useSleepStatus', () => {
  it('on GOING_TO_SLEEP: flips btState, shows a toast, records the panel, and tears down the BLE link', async () => {
    const updateDevice = jest.fn();
    const onToast = jest.fn();
    const device = makeDevice();
    renderSleepHook({ device, updateDevice, onToast });

    expect(bleMock.subscribeGoingToSleep).toHaveBeenCalledWith('device-1', expect.any(Function));

    await act(async () => {
      captureSleepCallback()();
      // Flush the async teardown IIFE (stopLogStreaming + disconnect).
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      btState: 'sleeping',
      connected: false,
      paired: false,
    });
    expect(onToast).toHaveBeenCalledWith({
      message: 'ESP32 entering Deep Sleep mode',
      icon: 'sleep',
    });
    expect(mockPush).toHaveBeenCalledWith('sleeping', 'ESP32 entering Deep Sleep mode');

    // Same teardown order as `DevicesList.handleDisconnect`: STOP opcode first,
    // then disconnect. Both best-effort.
    expect(bleMock.stopLogStreaming).toHaveBeenCalledTimes(1);
    expect(bleMock.stopLogStreaming).toHaveBeenCalledWith('device-1');
    expect(bleMock.disconnect).toHaveBeenCalledTimes(1);
    expect(bleMock.disconnect).toHaveBeenCalledWith('device-1');
    // `jest`'s built-in matchers don't include `toHaveBeenCalledAfter`; the
    // invocationCallOrder array is the supported way to assert call ordering.
    expect(bleMock.stopLogStreaming.mock.invocationCallOrder[0]).toBeLessThan(
      bleMock.disconnect.mock.invocationCallOrder[0],
    );
  });

  it('does not subscribe while btState !== "connected"', () => {
    const updateDevice = jest.fn();
    const onToast = jest.fn();
    renderSleepHook({ device: makeDevice({ btState: 'sleeping' }), updateDevice, onToast });

    expect(bleMock.subscribeGoingToSleep).not.toHaveBeenCalled();
    expect(updateDevice).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
  });

  it('singleton: a second GOING_TO_SLEEP while already in the same session is a no-op', async () => {
    const updateDevice = jest.fn();
    const onToast = jest.fn();
    renderSleepHook({ device: makeDevice(), updateDevice, onToast });

    const cb = captureSleepCallback();
    await act(async () => {
      cb();
      await Promise.resolve();
      await Promise.resolve();
    });

    // The contract guarantees the token is emitted exactly once; guard against
    // the unlikely replay that races the state update by emitting a second time
    // before the parent has re-rendered to flip `btState` to `'sleeping'`.
    await act(async () => {
      cb();
      await Promise.resolve();
    });

    expect(updateDevice).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(bleMock.disconnect).toHaveBeenCalledTimes(1);
    expect(bleMock.stopLogStreaming).toHaveBeenCalledTimes(1);
  });

  it('tears down the subscription on unmount', () => {
    const subRemove = jest.fn();
    bleMock.subscribeGoingToSleep.mockReturnValueOnce({ remove: subRemove });
    const { unmount } = renderSleepHook({
      device: makeDevice(),
      updateDevice: jest.fn(),
      onToast: jest.fn(),
    });
    unmount();
    expect(subRemove).toHaveBeenCalledTimes(1);
  });

  it('re-runs the subscription when btState transitions from connected to sleeping', async () => {
    const updateDevice = jest.fn();
    const onToast = jest.fn();
    const { rerender } = renderSleepHook({
      device: makeDevice(),
      updateDevice,
      onToast,
    });

    // First render installs the subscription.
    expect(bleMock.subscribeGoingToSleep).toHaveBeenCalledTimes(1);
    const cb = captureSleepCallback();

    await act(async () => {
      cb();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Simulate the parent's reaction: flip btState to 'sleeping'. The effect's
    // deps `[deviceId, btState]` re-run, tearing down the old subscription and
    // returning early the second time around (no subscription installed).
    rerender({
      device: makeDevice({ btState: 'sleeping', connected: false, paired: false }),
      updateDevice,
      onToast,
    });

    // No new subscription installed while btState !== 'connected'.
    expect(bleMock.subscribeGoingToSleep).toHaveBeenCalledTimes(1);
  });
});
