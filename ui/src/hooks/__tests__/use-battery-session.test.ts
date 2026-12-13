import { act, renderHook } from '@testing-library/react-native';
import { appStateMock, emitAppState, makeDevice } from '@/__tests__/test-support';
import { useBatterySession } from '@/hooks/use-battery-session';
import { refreshBattery } from '@/services/battery-session';
import * as ble from '@/services/ble';
import * as http from '@/services/http';
import { useBatteryStore, isBatteryCurrent } from '@/stores/battery-store';
import type { Device } from '@/types/device';

jest.mock('@/services/ble', () => ({
  queryBatteryStatus: jest.fn().mockResolvedValue(undefined),
  subscribeStatusTokens: jest.fn(() => ({ ready: Promise.resolve(), remove: jest.fn() })),
}));
jest.mock('@/services/http', () => ({ fetchBatteryStatus: jest.fn().mockResolvedValue(null) }));
const query = ble.queryBatteryStatus as jest.Mock;
const subscribe = ble.subscribeStatusTokens as jest.Mock;
const fetchBattery = http.fetchBatteryStatus as jest.Mock;
const reading = { supported: true, voltage_mv: 3920, level_pct: 72, charge_state: 'charging' };
const wifi = () =>
  makeDevice({ connectionMode: 'wifi_network', wifiState: 'connected', ip: '192.168.1.2' });
const entry = () => useBatteryStore.getState().byDeviceId['device-1'];
const report = (value = reading) => useBatteryStore.getState().acceptSnapshot('device-1', value);

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  appStateMock.currentState = 'active';
  useBatteryStore.setState({ byDeviceId: {} });
  fetchBattery.mockResolvedValue(null);
  subscribe.mockImplementation(() => ({ ready: Promise.resolve(), remove: jest.fn() }));
  query.mockResolvedValue(undefined);
});
afterEach(() => jest.useRealTimers());

it('waits for BLE subscription readiness and never polls the command', async () => {
  let ready!: () => void;
  subscribe.mockReturnValue({
    ready: new Promise<void>((resolve) => {
      ready = resolve;
    }),
    remove: jest.fn(),
  });
  renderHook(() => useBatterySession(makeDevice()));
  expect(query).not.toHaveBeenCalled();
  await act(async () => ready());
  expect(query).toHaveBeenCalledWith('device-1');
  act(() => {
    report();
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(60_000);
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(isBatteryCurrent(entry())).toBe(false);
  act(() => {
    report();
  });
  expect(isBatteryCurrent(entry())).toBe(true);
});

it('settles ignored legacy BLE queries without changing the usable link', async () => {
  const device = makeDevice();
  renderHook(() => useBatterySession(device));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(4000);
  });
  expect(entry().refreshing).toBe(false);
  expect(entry().snapshot).toBeUndefined();
  expect(device.btState).toBe('connected');
});

it('coalesces requests and refreshes on foreground return', async () => {
  renderHook(() => useBatterySession(makeDevice()));
  await act(async () => {
    void refreshBattery('device-1');
  });
  expect(query).toHaveBeenCalledTimes(1);
  act(() => {
    report();
  });
  await act(async () => {});
  emitAppState('background');
  emitAppState('active');
  await act(async () => {});
  expect(query).toHaveBeenCalledTimes(2);
});

it.each([
  makeDevice({ btState: 'sleeping' }),
  makeDevice({ connectionMode: 'off' }),
  makeDevice({ connectionMode: 'wifi_network', ip: undefined }),
  makeDevice({ connectionMode: 'wifi_network', ip: '192.168.1.2', wifiState: 'error' }),
  makeDevice({ connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'bringUp' } }),
])('never reads on an unusable or switching session %#', (device) => {
  renderHook(() => useBatterySession(device));
  expect(query).not.toHaveBeenCalled();
  expect(fetchBattery).not.toHaveBeenCalled();
});

it('keeps an event that arrived after the HTTP read started', async () => {
  let resolve!: (value: unknown) => void;
  fetchBattery.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderHook(() => useBatterySession(wifi()));
  act(() => {
    report({ ...reading, voltage_mv: 4100, level_pct: 90 });
  });
  await act(async () => {
    resolve(reading);
  });
  expect(entry().snapshot?.level_pct).toBe(90);
  expect(query).not.toHaveBeenCalled();
  expect(isBatteryCurrent(entry())).toBe(true);
});

it('ignores a previous-session HTTP completion after reconnect', async () => {
  let resolve!: (value: unknown) => void;
  fetchBattery.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { rerender } = renderHook(({ device }: { device: Device }) => useBatterySession(device), {
    initialProps: { device: wifi() },
  });
  rerender({ device: { ...wifi(), wifiState: 'disconnected' } });
  rerender({ device: wifi() });
  await act(async () => {
    resolve(reading);
  });
  expect(entry().snapshot).toBeUndefined();
  expect(isBatteryCurrent(entry())).toBe(false);
});

it('bounds a hanging HTTP read and ignores its eventual result', async () => {
  let resolve!: (value: unknown) => void;
  fetchBattery.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderHook(() => useBatterySession(wifi()));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(4000);
  });
  expect(entry().refreshing).toBe(false);
  await act(async () => {
    resolve(reading);
  });
  expect(entry().snapshot).toBeUndefined();
});

it('retains the last accepted sample as old on disconnect, with timer cleanup', async () => {
  const { unmount } = renderHook(() => useBatterySession(makeDevice()));
  act(() => {
    report();
  });
  await act(async () => {});
  expect(isBatteryCurrent(entry())).toBe(true);
  unmount();
  expect(entry().snapshot?.level_pct).toBe(72);
  expect(isBatteryCurrent(entry())).toBe(false);
  jest.runAllTicks();
  expect(jest.getTimerCount()).toBe(0);
  await expect(refreshBattery('device-1')).resolves.toBeUndefined();
});

it('makes a failed optional HTTP refresh local and stale', async () => {
  fetchBattery.mockResolvedValueOnce(reading);
  renderHook(() => useBatterySession(wifi()));
  await act(async () => {});
  expect(isBatteryCurrent(entry())).toBe(true);
  fetchBattery.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    await refreshBattery('device-1');
  });
  expect(entry().snapshot?.level_pct).toBe(72);
  expect(isBatteryCurrent(entry())).toBe(false);
  expect(query).not.toHaveBeenCalled();
});
