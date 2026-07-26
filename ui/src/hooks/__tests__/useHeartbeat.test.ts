import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import * as ble from '@/services/ble';
import { BLE_HEARTBEAT_INTERVAL_MS } from '@/constants/ble';
import type { ConnectionState } from '@/types/device';
import { useHeartbeat } from '@/hooks/useHeartbeat';

// Mock the BLE service surface the hook depends on. Only the three callsites
// (writePing, subscribeDisconnect, subscribeGoingToSleep) need stubs; the rest
// of the module is dead weight for this hook.
jest.mock('@/services/ble', () => ({
  __esModule: true,
  writePing: jest.fn().mockResolvedValue(undefined),
  subscribeDisconnect: jest.fn().mockReturnValue({ remove: jest.fn() }),
  subscribeGoingToSleep: jest.fn().mockReturnValue({ remove: jest.fn() }),
}));

type BleMock = {
  writePing: jest.Mock;
  subscribeDisconnect: jest.Mock;
  subscribeGoingToSleep: jest.Mock;
};
const bleMock = ble as unknown as BleMock;

interface HookProps {
  deviceId: string | null;
  btState: ConnectionState;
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

function captureDisconnect(): () => void {
  const calls = bleMock.subscribeDisconnect.mock.calls;
  const cb = calls[calls.length - 1]?.[1] as (() => void) | undefined;
  if (typeof cb !== 'function') {
    throw new Error('no subscribeDisconnect callback registered');
  }
  return cb;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  appStateMock.currentState = 'active';
  bleMock.writePing.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useHeartbeat', () => {
  it('starts the interval on connected+active and writes PING after the cadence', () => {
    renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    expect(bleMock.subscribeDisconnect).toHaveBeenCalledWith('device-1', expect.any(Function));
    expect(bleMock.subscribeGoingToSleep).toHaveBeenCalledWith('device-1', expect.any(Function));
    expect(bleMock.writePing).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
  });

  it('does not start the interval when btState is not connected', () => {
    renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connecting' },
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 3);
    });
    expect(bleMock.writePing).not.toHaveBeenCalled();
    expect(bleMock.subscribeDisconnect).not.toHaveBeenCalled();
  });

  it('clears the interval when btState flips to sleeping', () => {
    const { rerender } = renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    rerender({ deviceId: 'device-1', btState: 'sleeping' });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 3);
    });
    // btState !== 'connected' tears down the interval — no further ticks.
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
  });

  it('clears the interval when btState flips to disconnected', () => {
    const { rerender } = renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    rerender({ deviceId: 'device-1', btState: 'disconnected' });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 3);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
  });

  it('clears the interval on background and restarts on active without a double interval', () => {
    renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    emitAppState('background');
    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 5);
    });
    // Still only the one tick from before backgrounding — paused.
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    emitAppState('active');
    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    // Restarted: exactly one more tick. Two intervals firing together would
    // have produced two more writes (total 3), not one (total 2).
    expect(bleMock.writePing).toHaveBeenCalledTimes(2);
  });

  it('warns on a rejected writePing and keeps the interval running', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    bleMock.writePing.mockRejectedValueOnce(new Error('transient BLE write'));

    renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    // Tick 1: rejected write — flush both the timer and the rejected promise's
    // microtask chain inside an async act so the `.catch` runs.
    await act(async () => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();

    // Tick 2: next cadence retry — the interval kept running.
    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(2);

    warn.mockRestore();
  });

  it('clears the interval when subscribeDisconnect fires', () => {
    renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    const disconnect = captureDisconnect();
    act(() => {
      disconnect();
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 5);
    });
    // Interval cleared by the disconnect callback — no further ticks.
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
  });

  it('clears the interval when subscribeGoingToSleep fires', () => {
    renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS);
    });
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);

    const sleepCalls = bleMock.subscribeGoingToSleep.mock.calls;
    const sleepCb = sleepCalls[sleepCalls.length - 1][1] as () => void;
    act(() => {
      sleepCb();
    });

    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 5);
    });
    // Eager stop on the sleep notice — no PING after GOING_TO_SLEEP.
    expect(bleMock.writePing).toHaveBeenCalledTimes(1);
  });

  it('tears down its subscriptions on unmount', () => {
    const disconnectSub = { remove: jest.fn() };
    const sleepSub = { remove: jest.fn() };
    bleMock.subscribeDisconnect.mockReturnValueOnce(disconnectSub);
    bleMock.subscribeGoingToSleep.mockReturnValueOnce(sleepSub);

    const { unmount } = renderHook((p: HookProps) => useHeartbeat(p.deviceId, p.btState), {
      initialProps: { deviceId: 'device-1', btState: 'connected' },
    });

    unmount();

    expect(disconnectSub.remove).toHaveBeenCalledTimes(1);
    expect(sleepSub.remove).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(BLE_HEARTBEAT_INTERVAL_MS * 5);
    });
    expect(bleMock.writePing).not.toHaveBeenCalled();
  });
});
