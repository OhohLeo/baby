import { BleManager, State } from 'react-native-ble-plx';
import * as blePlxMock from 'react-native-ble-plx';
import * as ble from '@/services/ble';
import { BLE_PAYLOAD_TOKENS, BLE_UUIDS } from '@/constants/ble';

jest.mock('react-native-ble-plx', () => {
  const mockMonitor = jest.fn();
  const mockRead = jest.fn();
  const mockWrite = jest.fn();
  const mockConnect = jest.fn();
  const mockCancelConnection = jest.fn();
  const mockStartScan = jest.fn();
  const mockStopScan = jest.fn();
  const mockState = jest.fn();

  const Subscription = { remove: jest.fn() };
  const FakeDevice = {
    discoverAllServicesAndCharacteristics: jest.fn().mockResolvedValue({}),
  };

  const BleManager = jest.fn().mockImplementation(() => ({
    state: mockState,
    startDeviceScan: mockStartScan,
    stopDeviceScan: mockStopScan,
    connectToDevice: mockConnect,
    cancelDeviceConnection: mockCancelConnection,
    readCharacteristicForDevice: mockRead,
    writeCharacteristicWithResponseForDevice: mockWrite,
    monitorCharacteristicForDevice: mockMonitor,
  }));

  return {
    BleManager,
    State: { Unsupported: 'Unsupported', PoweredOn: 'PoweredOn' },
    Subscription,
    Device: FakeDevice,
    __mocks: {
      mockMonitor,
      mockRead,
      mockWrite,
      mockConnect,
      mockCancelConnection,
      mockStartScan,
      mockStopScan,
      mockState,
    },
  };
});

const mocks = blePlxMock as unknown as {
  __mocks: Record<string, jest.Mock>;
  Device: { discoverAllServicesAndCharacteristics: jest.Mock };
  Subscription: { remove: jest.Mock };
};

beforeEach(() => {
  jest.clearAllMocks();
  mocks.__mocks.mockState.mockResolvedValue(State.PoweredOn);
});

describe('ble service: readFirmwareRevision', () => {
  it('decodes the base64 Firmware Revision value', async () => {
    // base64('baby-fw-1.0.0') === YmFieS1mdy0xLjAuMA==
    mocks.__mocks.mockRead.mockResolvedValue({
      value: btoa('baby-fw-1.0.0'),
      uuid: BLE_UUIDS.FIRMWARE_REVISION_CHARACTERISTIC,
    });
    const value = await ble.readFirmwareRevision('device-1');
    expect(mocks.__mocks.mockRead).toHaveBeenCalledWith(
      'device-1',
      BLE_UUIDS.DEVICE_INFO_SERVICE,
      BLE_UUIDS.FIRMWARE_REVISION_CHARACTERISTIC,
    );
    expect(value).toBe('baby-fw-1.0.0');
  });

  it('returns empty string when characteristic value is null', async () => {
    mocks.__mocks.mockRead.mockResolvedValue({ value: null });
    const value = await ble.readFirmwareRevision('device-1');
    expect(value).toBe('');
  });
});

describe('ble service: writePing', () => {
  it('writes exactly the 4-byte ASCII PING (base64-encoded)', async () => {
    mocks.__mocks.mockWrite.mockResolvedValue({});
    await ble.writePing('device-1');
    expect(mocks.__mocks.mockWrite).toHaveBeenCalledTimes(1);
    const [deviceId, service, characteristic, encoded] = mocks.__mocks.mockWrite.mock.calls[0];
    expect(deviceId).toBe('device-1');
    expect(service).toBe(BLE_UUIDS.BABY_CONTROL_SERVICE);
    expect(characteristic).toBe(BLE_UUIDS.COMMAND_CHARACTERISTIC);
    // base64-decode the payload and assert exactly the 4 bytes PING
    const decoded = atob(encoded);
    expect(decoded).toBe(BLE_PAYLOAD_TOKENS.PING);
    expect([...decoded]).toHaveLength(4);
  });
});

describe('ble service: subscribeStatusTokens', () => {
  function emit(monitor: jest.Mock, base64Value: string) {
    const callback = monitor.mock.calls[0][3] as (
      error: unknown,
      characteristic: { value?: string | null } | null,
    ) => void;
    callback(null, { value: base64Value });
  }

  it('forwards LINK_READY and PONG and ignores other Status payloads', () => {
    const onToken = jest.fn();
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
    const sub = ble.subscribeStatusTokens('device-1', onToken);
    expect(sub).toBeDefined();
    expect(mocks.__mocks.mockMonitor).toHaveBeenCalledWith(
      'device-1',
      BLE_UUIDS.BABY_CONTROL_SERVICE,
      BLE_UUIDS.STATUS_CHARACTERISTIC,
      expect.any(Function),
    );

    // Emit LINK_READY then PONG then a non-token wi-fi status payload
    emit(mocks.__mocks.mockMonitor, btoa(BLE_PAYLOAD_TOKENS.LINK_READY));
    emit(mocks.__mocks.mockMonitor, btoa(BLE_PAYLOAD_TOKENS.PONG));
    emit(mocks.__mocks.mockMonitor, btoa('CONNECTED:wifi'));

    expect(onToken).toHaveBeenCalledTimes(2);
    expect(onToken).toHaveBeenNthCalledWith(1, BLE_PAYLOAD_TOKENS.LINK_READY);
    expect(onToken).toHaveBeenNthCalledWith(2, BLE_PAYLOAD_TOKENS.PONG);
    expect(onToken).not.toHaveBeenCalledWith('CONNECTED:wifi');
  });

  it('does not forward when monitor reports an error', () => {
    const onToken = jest.fn();
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
    ble.subscribeStatusTokens('device-1', onToken);
    const callback = mocks.__mocks.mockMonitor.mock.calls[0][3] as (
      error: unknown,
      characteristic: { value?: string | null } | null,
    ) => void;
    callback(new Error('monitor down'), null);
    expect(onToken).not.toHaveBeenCalled();
  });
});

// keep BleManager referenced so the mocked constructor path is covered
void BleManager;
