// Shared ble-plx mock for the hook tests. The hook reaches ble service which
// calls BleManager methods, plus useBleScan which also uses ble service.
jest.mock('react-native-ble-plx', () => {
  const monitorSub = { remove: jest.fn() };
  const monitor = jest.fn().mockReturnValue(monitorSub);
  const read = jest.fn();
  const write = jest.fn().mockResolvedValue({});
  const connectToDevice = jest.fn();
  const cancelConnection = jest.fn().mockResolvedValue(undefined);
  const startScan = jest.fn();
  const stopScan = jest.fn();
  const state = jest.fn().mockResolvedValue('PoweredOn');

  const BleManager = jest.fn().mockImplementation(() => ({
    state,
    startDeviceScan: startScan,
    stopDeviceScan: stopScan,
    connectToDevice,
    cancelDeviceConnection: cancelConnection,
    readCharacteristicForDevice: read,
    writeCharacteristicWithResponseForDevice: write,
    monitorCharacteristicForDevice: monitor,
  }));

  return {
    BleManager,
    State: { Unsupported: 'Unsupported', PoweredOn: 'PoweredOn' },
    Subscription: monitorSub,
    // Device instances returned from scan; the hook only reads device.id + name
    Device: function Device(this: unknown, id: string, name: string | null) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (this as any).id = id;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (this as any).name = name;
    },
    __monitorSub: monitorSub,
    __monitor: monitor,
    __read: read,
    __write: write,
    __connectToDevice: connectToDevice,
    __cancelConnection: cancelConnection,
    __startScan: startScan,
    __stopScan: stopScan,
  };
});

// Override the PermissionsAndroid mock per-test (the global jest.setup.ts mock
// provides the rest of react-native). We set requestMultiple to a controllable
// jest.fn so individual tests can flip it to "denied".
jest.mock('react-native', () => ({
  Platform: { OS: 'android', Version: 33, select: (o: { android?: unknown }) => o.android },
  PermissionsAndroid: {
    PERMISSIONS: {
      BLUETOOTH_SCAN: 'android.permission.BLUETOOTH_SCAN',
      BLUETOOTH_CONNECT: 'android.permission.BLUETOOTH_CONNECT',
      ACCESS_FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION',
    },
    RESULTS: { GRANTED: 'granted', DENIED: 'denied', NEVER_ASK_AGAIN: 'never_ask_again' },
    requestMultiple: jest.fn().mockResolvedValue({
      'android.permission.BLUETOOTH_SCAN': 'granted',
      'android.permission.BLUETOOTH_CONNECT': 'granted',
      'android.permission.ACCESS_FINE_LOCATION': 'granted',
    }),
    check: jest.fn().mockResolvedValue(false),
    openSettings: jest.fn(),
  },
  View: 'View',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T>(s: T): T => s },
  Pressable: 'Pressable',
  Linking: { openSettings: jest.fn(), openURL: jest.fn() },
}));

import { renderHook, act, waitFor } from '@testing-library/react-native';
import * as blePlx from 'react-native-ble-plx';
import { useBleConnection } from '@/hooks/use-ble-connection';
import { BLE_PAYLOAD_TOKENS } from '@/constants/ble';

const m = blePlx as unknown as {
  __monitor: jest.Mock;
  __read: jest.Mock;
  __write: jest.Mock;
  __connectToDevice: jest.Mock;
  __cancelConnection: jest.Mock;
  __startScan: jest.Mock;
  __stopScan: jest.Mock;
  Device: new (id: string, name: string | null) => { id: string; name: string | null };
};

// requestMultiple is provided by the react-native mock as a jest.fn; pull it
// out via a typed cast so we can drive its resolved values per-test.
import * as rnMock from 'react-native';
const requestMultiple = (
  rnMock as unknown as {
    PermissionsAndroid: { requestMultiple: jest.Mock };
  }
).PermissionsAndroid.requestMultiple;

beforeEach(() => {
  jest.clearAllMocks();
  requestMultiple.mockResolvedValue({
    'android.permission.BLUETOOTH_SCAN': 'granted',
    'android.permission.BLUETOOTH_CONNECT': 'granted',
    'android.permission.ACCESS_FINE_LOCATION': 'granted',
  });
  m.__read.mockResolvedValue({ value: btoa('baby-fw-1.0.0') });
  m.__connectToDevice.mockResolvedValue({
    id: 'device-1',
    name: 'baby',
    discoverAllServicesAndCharacteristics: jest.fn().mockResolvedValue({}),
  });
  m.__monitor.mockReturnValue({ remove: jest.fn() });
});

function fireMonitorListener(error: unknown, value: string | null) {
  const listener = m.__monitor.mock.calls[0][3] as (
    err: unknown,
    characteristic: { value?: string | null } | null,
  ) => void;
  listener(error, value === null ? null : { value });
}

describe('useBleConnection state machine', () => {
  it('drives idle → scanning → connecting → discovering → connected (linkReady) → round-trip Ok', async () => {
    const { result } = renderHook(() => useBleConnection());
    expect(result.current.state.kind).toBe('idle');

    await act(async () => {
      await result.current.startScan();
    });
    expect(result.current.state.kind).toBe('scanning');

    const device = new m.Device('device-1', 'baby');
    await act(async () => {
      await result.current.connectDevice(device as never);
    });
    // After connect: read firmwareRevision + subscribeStatusTokens + connected(linkReady:false)
    expect(result.current.state.kind).toBe('connected');
    if (result.current.state.kind !== 'connected') return;
    expect(result.current.state.firmwareRevision).toBe('baby-fw-1.0.0');
    expect(result.current.state.linkReady).toBe(false);
    expect(result.current.state.roundTripOk).toBe(false);

    // Device emits LINK_READY → linkReady becomes true
    await act(async () => {
      fireMonitorListener(null, btoa(BLE_PAYLOAD_TOKENS.LINK_READY));
    });
    expect(result.current.state.kind).toBe('connected');
    if (result.current.state.kind !== 'connected') return;
    expect(result.current.state.linkReady).toBe(true);

    // User taps Send PING
    m.__write.mockClear();
    await act(async () => {
      await result.current.sendPing();
    });
    expect(m.__write).toHaveBeenCalledTimes(1);
    if (result.current.state.kind !== 'connected') return;
    expect(result.current.state.lastPing).toBe(BLE_PAYLOAD_TOKENS.PING);

    // Device emits PONG → roundTripOk true
    await act(async () => {
      fireMonitorListener(null, btoa(BLE_PAYLOAD_TOKENS.PONG));
    });
    if (result.current.state.kind !== 'connected') return;
    expect(result.current.state.lastPong).toBe(BLE_PAYLOAD_TOKENS.PONG);
    expect(result.current.state.roundTripOk).toBe(true);
  });

  it('drives the permission_denied error path', async () => {
    requestMultiple.mockResolvedValueOnce({
      'android.permission.BLUETOOTH_SCAN': 'denied',
      'android.permission.BLUETOOTH_CONNECT': 'denied',
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
    });
    const { result } = renderHook(() => useBleConnection());
    await act(async () => {
      await result.current.startScan();
    });
    expect(result.current.state).toEqual({ kind: 'error', reason: 'permission_denied' });
  });

  it('drives the connect_failed error path', async () => {
    m.__connectToDevice.mockRejectedValueOnce(new Error('connect failed'));
    const { result } = renderHook(() => useBleConnection());
    await act(async () => {
      await result.current.startScan();
    });
    expect(result.current.state.kind).toBe('scanning');
    const device = new m.Device('device-1', 'baby');
    await act(async () => {
      await result.current.connectDevice(device as never);
    });
    expect(result.current.state).toEqual({ kind: 'error', reason: 'connect_failed' });
  });

  it('drives the deviceNotFound path when the scan window elapses with no devices', async () => {
    jest.useFakeTimers();
    try {
      const { result } = renderHook(() => useBleConnection());
      await act(async () => {
        await result.current.startScan();
      });
      expect(result.current.state.kind).toBe('scanning');
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
      await waitFor(() => {
        expect(result.current.state.kind).toBe('deviceNotFound');
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('disconnect returns to idle', async () => {
    const { result } = renderHook(() => useBleConnection());
    await act(async () => {
      await result.current.startScan();
    });
    const device = new m.Device('device-1', 'baby');
    await act(async () => {
      await result.current.connectDevice(device as never);
    });
    expect(result.current.state.kind).toBe('connected');
    await act(async () => {
      await result.current.disconnectDevice();
    });
    expect(result.current.state.kind).toBe('idle');
    expect(m.__cancelConnection).toHaveBeenCalledWith('device-1');
  });
});
