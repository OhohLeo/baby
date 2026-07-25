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

describe('ble service: subscribeLogStartRefused', () => {
  function emit(base64Value: string) {
    const callback = mocks.__mocks.mockMonitor.mock.calls[0][3] as (
      error: unknown,
      characteristic: { value?: string | null } | null,
    ) => void;
    callback(null, { value: base64Value });
  }

  it('reports the negotiated MTU and ignores unrelated Status payloads', () => {
    const onRefused = jest.fn();
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
    ble.subscribeLogStartRefused('device-1', onRefused);

    emit(btoa(BLE_PAYLOAD_TOKENS.LINK_READY));
    emit(btoa('CONNECTED:wifi'));
    // iOS/CoreBluetooth caps the ATT MTU at 185, below the 256 streaming floor.
    emit(btoa(`${BLE_PAYLOAD_TOKENS.LOG_REFUSED_MTU}:185`));

    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(onRefused).toHaveBeenCalledWith(185);
  });
});

describe('ble service: Web Bluetooth link recovery', () => {
  // Regression: the peripheral drops the GATT link on its own (deep sleep, idle
  // timeout). The web transport kept a stale `server` and a cache of
  // characteristics bound to the dead link, so starting the log stream threw
  // "Failed to execute 'getPrimaryService' ... GATT Server is disconnected".
  function makeFakeDevice() {
    const listeners: (() => void)[] = [];
    const characteristic = {
      writeValueWithoutResponse: jest.fn().mockResolvedValue(undefined),
    };
    const service = { getCharacteristic: jest.fn().mockResolvedValue(characteristic) };
    const getPrimaryService = jest.fn(async () => {
      if (!gatt.connected) {
        throw new Error("Failed to execute 'getPrimaryService': GATT Server is disconnected.");
      }
      return service;
    });
    // Annotated explicitly: `connect` resolves to `gatt` itself, which TS cannot
    // infer from a self-referential initializer.
    const gatt: {
      connected: boolean;
      getPrimaryService: jest.Mock;
      connect: jest.Mock;
      disconnect: jest.Mock;
    } = {
      connected: false,
      getPrimaryService,
      connect: jest.fn(async () => {
        gatt.connected = true;
        return gatt;
      }),
      disconnect: jest.fn(() => {
        gatt.connected = false;
      }),
    };
    const device = {
      id: 'web-device-1',
      name: 'baby',
      gatt,
      addEventListener: jest.fn((_type: string, listener: () => void) => {
        listeners.push(listener);
      }),
    };
    // Simulate the peripheral dropping the link: flip the flag and fire the
    // event the browser would fire.
    const dropLink = () => {
      gatt.connected = false;
      listeners.forEach((l) => l());
    };
    return { device, gatt, getPrimaryService, characteristic, dropLink };
  }

  async function pickDevice(fake: ReturnType<typeof makeFakeDevice>) {
    (globalThis as unknown as { navigator: unknown }).navigator = {
      bluetooth: { requestDevice: jest.fn().mockResolvedValue(fake.device) },
    };
    await ble.startScanWeb(jest.fn());
  }

  it('starts the log stream after the link dropped before any characteristic was resolved', async () => {
    // The reported failure exactly: pair, the device sleeps, then the user hits
    // Start. The cache is empty, so this went straight to getPrimaryService on a
    // dead server and threw.
    const fake = makeFakeDevice();
    await pickDevice(fake);

    await ble.connectWeb('web-device-1');
    fake.dropLink();

    await expect(ble.startLogStreamingWeb('web-device-1')).resolves.toBeUndefined();
    expect(fake.gatt.connect).toHaveBeenCalledTimes(2);
    expect(fake.characteristic.writeValueWithoutResponse).toHaveBeenCalledTimes(1);
  });

  it('reconnects and re-resolves the characteristic after the link drops', async () => {
    const fake = makeFakeDevice();
    await pickDevice(fake);

    await ble.connectWeb('web-device-1');
    expect(fake.gatt.connect).toHaveBeenCalledTimes(1);

    // Warm the characteristic cache over the live link.
    await ble.startLogStreamingWeb('web-device-1');
    expect(fake.getPrimaryService).toHaveBeenCalledTimes(1);

    fake.dropLink();

    // Previously this threw; it must now reconnect and resolve a fresh
    // characteristic rather than reuse the one bound to the dead link.
    await expect(ble.startLogStreamingWeb('web-device-1')).resolves.toBeUndefined();
    expect(fake.gatt.connect).toHaveBeenCalledTimes(2);
    expect(fake.getPrimaryService).toHaveBeenCalledTimes(2);
    expect(fake.characteristic.writeValueWithoutResponse).toHaveBeenCalledTimes(2);
  });

  it('registers the gattserverdisconnected listener exactly once', async () => {
    const fake = makeFakeDevice();
    await pickDevice(fake);

    await ble.connectWeb('web-device-1');
    fake.dropLink();
    await ble.connectWeb('web-device-1');

    expect(fake.device.addEventListener).toHaveBeenCalledTimes(1);
    expect(fake.device.addEventListener).toHaveBeenCalledWith(
      'gattserverdisconnected',
      expect.any(Function),
    );
  });

  it('keeps the Web Bluetooth handle after disconnect so reconnect works', async () => {
    const fake = makeFakeDevice();
    await pickDevice(fake);

    await ble.connectWeb('web-device-1');
    expect(fake.gatt.connect).toHaveBeenCalledTimes(1);

    await ble.disconnectWeb('web-device-1');
    expect(fake.gatt.disconnect).toHaveBeenCalledTimes(1);
    expect(fake.gatt.connected).toBe(false);

    // Previously threw "Unknown Web Bluetooth device" because disconnectWeb
    // deleted the only BluetoothDevice handle from the in-memory map.
    await expect(ble.connectWeb('web-device-1')).resolves.toBe(fake.device);
    expect(fake.gatt.connect).toHaveBeenCalledTimes(2);
    expect(fake.gatt.connected).toBe(true);
  });

  it('does not reconnect just to deliver a best-effort STOP on a dead link', async () => {
    const fake = makeFakeDevice();
    await pickDevice(fake);
    await ble.connectWeb('web-device-1');
    fake.dropLink();

    await expect(ble.stopLogStreamingWeb('web-device-1')).resolves.toBeUndefined();
    // connect was only called once during connectWeb — STOP must not call it again.
    expect(fake.gatt.connect).toHaveBeenCalledTimes(1);
    expect(fake.characteristic.writeValueWithoutResponse).not.toHaveBeenCalled();
  });

  it('rehydrates a permitted device via getDevices after the in-memory map is cleared', async () => {
    const fake = makeFakeDevice();
    const getDevices = jest.fn().mockResolvedValue([fake.device]);
    (globalThis as unknown as { navigator: unknown }).navigator = {
      bluetooth: {
        requestDevice: jest.fn().mockResolvedValue(fake.device),
        getDevices,
      },
    };
    await ble.startScanWeb(jest.fn());
    await ble.forgetWebDevice('web-device-1');

    await expect(ble.connectWeb('web-device-1')).resolves.toBe(fake.device);
    expect(getDevices).toHaveBeenCalled();
    expect(fake.gatt.connect).toHaveBeenCalledTimes(1);
  });

  it('revokes the origin permission via BluetoothDevice.forget when available', async () => {
    const fake = makeFakeDevice();
    const forget = jest.fn().mockResolvedValue(undefined);
    Object.assign(fake.device, { forget });
    await pickDevice(fake);
    await ble.connectWeb('web-device-1');

    await ble.forgetWebDevice('web-device-1');

    // Dropping the map entry alone leaves the device permitted, so getDevices()
    // rehydrates the very same handle and "forget" forgets nothing.
    expect(forget).toHaveBeenCalledTimes(1);
    expect(fake.gatt.disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps the live GATT link when the same handle is re-picked from the chooser', async () => {
    const fake = makeFakeDevice();
    await pickDevice(fake);
    await ble.connectWeb('web-device-1');

    // The user opens the chooser again and picks the device that is already
    // connected. Overwriting the entry orphaned `server`, so disconnectWeb
    // became a no-op and the link stayed open with nothing pointing at it.
    await pickDevice(fake);
    await ble.disconnectWeb('web-device-1');

    expect(fake.gatt.disconnect).toHaveBeenCalledTimes(1);
    expect(fake.gatt.connected).toBe(false);
    // ...and the disconnect listener is still registered exactly once.
    expect(fake.device.addEventListener).toHaveBeenCalledTimes(1);
  });

  it('shares one gatt.connect() between concurrent callers', async () => {
    const fake = makeFakeDevice();
    await pickDevice(fake);

    // pairDevice racing a Start toggle: both used to see `server` undefined and
    // each fired its own connect, which the peripheral saw as a connect storm.
    const [a, b] = await Promise.all([
      ble.connectWeb('web-device-1'),
      ble.connectWeb('web-device-1'),
    ]);

    expect(a).toBe(fake.device);
    expect(b).toBe(fake.device);
    expect(fake.gatt.connect).toHaveBeenCalledTimes(1);
  });
});

// keep BleManager referenced so the mocked constructor path is covered
void BleManager;
