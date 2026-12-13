import { act, renderHook } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import * as http from '@/services/http';
import { HttpTimeoutError } from '@/services/http-retry';
import { clientFor } from '@/services/baby-control-client';
import { CLOCK_SET_TIMEOUT_MS } from '@/constants/ble';
import type { Device } from '@/types/device';
import { useDeviceEvents } from '@/hooks/use-device-events';

// contracts/http/openapi.yaml `POST /clock`: sent on EVERY Wi-Fi connection,
// without awaiting the answer; a failed set is not retried; never over BLE.

jest.mock('@/services/http', () => ({
  __esModule: true,
  postClock: jest.fn(),
}));

const mockOff = jest.fn();
const mockOn = jest.fn((_event: string, _cb: (raw: string) => void) => mockOff);
jest.mock('@/services/baby-control-client', () => ({
  clientFor: jest.fn(() => ({ on: mockOn })),
}));

jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => ({ t: (key: string) => key, locale: 'en', setLocale: jest.fn() }),
}));

const mockPush = jest.fn();
jest.mock('@/stores/notifications-store', () => ({
  useNotificationsStore: (selector: (state: { push: jest.Mock }) => unknown) =>
    selector({ push: mockPush }),
}));

const postClock = http.postClock as jest.Mock;
const NOW = new Date('2026-12-13T11:37:00Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);

interface Props {
  device: Device | null;
  updateDevice: jest.Mock;
}

function wifiDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    transport: 'wifi',
    connectionMode: 'wifi_network',
    ip: '192.168.1.5',
    btState: 'disconnected',
    ...overrides,
  });
}

function render(props: Props) {
  return renderHook((p: Props) => useDeviceEvents(p.device, p.updateDevice), {
    initialProps: props,
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  jest.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-60);
  postClock.mockResolvedValue({ set: true, utc: NOW_S, utc_offset: 60 });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('useDeviceEvents — device clock (POST /clock)', () => {
  it('sets the clock once per Wi-Fi connection, one short attempt, no retry', async () => {
    render({ device: wifiDevice(), updateDevice: jest.fn() });
    await flush();

    expect(postClock).toHaveBeenCalledTimes(1);
    expect(postClock).toHaveBeenCalledWith('http://192.168.1.5', NOW_S, 60, {
      timeoutsMs: [CLOCK_SET_TIMEOUT_MS],
      retryDelaysMs: [],
    });
  });

  it('stores the echoed state on the device', async () => {
    const updateDevice = jest.fn();
    render({ device: wifiDevice(), updateDevice });
    await flush();
    expect(updateDevice).toHaveBeenCalledWith('device-1', {
      clock: { set: true, utc: NOW_S, utc_offset: 60 },
    });
  });

  it('covers the phone hotspot too', async () => {
    render({
      device: wifiDevice({ connectionMode: 'wifi_hotspot', ip: '192.168.49.20' }),
      updateDevice: jest.fn(),
    });
    await flush();
    expect(postClock).toHaveBeenCalledWith('http://192.168.49.20', NOW_S, 60, expect.anything());
  });

  it('fires again on a new IP and on a mode change, not on an unrelated patch', async () => {
    const updateDevice = jest.fn();
    const { rerender } = render({ device: wifiDevice(), updateDevice });
    await flush();
    expect(postClock).toHaveBeenCalledTimes(1);

    // A rename (or the clock patch itself) must not re-send.
    rerender({ device: wifiDevice({ short: 'renamed' }), updateDevice });
    rerender({
      device: wifiDevice({ short: 'renamed', clock: { set: true, utc: NOW_S, utc_offset: 60 } }),
      updateDevice,
    });
    await flush();
    expect(postClock).toHaveBeenCalledTimes(1);

    rerender({ device: wifiDevice({ ip: '192.168.1.6' }), updateDevice });
    await flush();
    expect(postClock).toHaveBeenCalledTimes(2);

    rerender({
      device: wifiDevice({ ip: '192.168.1.6', connectionMode: 'wifi_hotspot' }),
      updateDevice,
    });
    await flush();
    // Same IP, both Wi-Fi: `onWifi` did not change, so no new connection.
    expect(postClock).toHaveBeenCalledTimes(2);

    rerender({ device: wifiDevice({ connectionMode: 'bluetooth' }), updateDevice });
    rerender({ device: wifiDevice({ ip: '192.168.1.6' }), updateDevice });
    await flush();
    expect(postClock).toHaveBeenCalledTimes(3);
  });

  it('never fires in Bluetooth mode, nor without an IP', async () => {
    const updateDevice = jest.fn();
    const { rerender } = render({
      device: makeDevice({ connectionMode: 'bluetooth', ip: '192.168.1.5' }),
      updateDevice,
    });
    rerender({ device: wifiDevice({ ip: undefined }), updateDevice });
    rerender({ device: null, updateDevice });
    await flush();
    expect(postClock).not.toHaveBeenCalled();
    expect(clientFor).not.toHaveBeenCalled();
  });

  it('sends nothing when the phone clock is outside the contract range', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.setSystemTime(new Date('2038-01-01T00:00:00Z')); // 2145916800
    render({ device: wifiDevice(), updateDevice: jest.fn() });
    await flush();
    expect(postClock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    // The event subscription is unaffected.
    expect(mockOn).toHaveBeenCalledWith('status', expect.any(Function));
  });

  it('a refused set (null) is silent: no device patch, no notification', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    postClock.mockResolvedValueOnce(null);
    const updateDevice = jest.fn();
    render({ device: wifiDevice(), updateDevice });
    await flush();
    expect(updateDevice).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a transport failure or timeout is silent and does not retry', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    postClock.mockRejectedValueOnce(new HttpTimeoutError());
    const updateDevice = jest.fn();
    render({ device: wifiDevice(), updateDevice });
    await flush();
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(postClock).toHaveBeenCalledTimes(1);
    expect(updateDevice).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not block the event subscription while the set is in flight', async () => {
    postClock.mockReturnValueOnce(new Promise(() => undefined));
    const updateDevice = jest.fn();
    render({ device: wifiDevice(), updateDevice });
    await flush();

    const onStatus = mockOn.mock.calls[0]?.[1] as (raw: string) => void;
    act(() => onStatus('CLOCK:set=0'));
    expect(updateDevice).toHaveBeenCalledWith('device-1', { clock: { set: false } });
  });

  it('drops a late answer once the device has left Wi-Fi', async () => {
    const answer = deferred<unknown>();
    postClock.mockReturnValueOnce(answer.promise);
    const updateDevice = jest.fn();
    const { rerender } = render({ device: wifiDevice(), updateDevice });
    await flush();

    rerender({ device: wifiDevice({ connectionMode: 'bluetooth' }), updateDevice });
    expect(mockOff).toHaveBeenCalledTimes(1);
    answer.resolve({ set: true, utc: NOW_S, utc_offset: 60 });
    await flush();
    expect(updateDevice).not.toHaveBeenCalled();
  });
});
