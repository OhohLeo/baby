import { Platform } from 'react-native';
import { BleManager, State } from 'react-native-ble-plx';
import * as blePlxMock from 'react-native-ble-plx';
import * as ble from '@/services/ble';
import { BLE_COMMANDS, BLE_PAYLOAD_TOKENS, BLE_UUIDS } from '@/constants/ble';

jest.mock('react-native-ble-plx', () => {
  const mockMonitor = jest.fn();
  const mockRead = jest.fn();
  const mockWrite = jest.fn();
  const mockConnect = jest.fn();
  const mockCancelConnection = jest.fn();
  const mockStartScan = jest.fn();
  const mockStopScan = jest.fn();
  const mockState = jest.fn();
  const mockOnDeviceDisconnected = jest.fn();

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
    onDeviceDisconnected: mockOnDeviceDisconnected,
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
      mockOnDeviceDisconnected,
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

/**
 * Decode the single Command-characteristic write and assert the shared
 * routing envelope (device / service / characteristic). One helper for every
 * writer test — the envelope block is >50 jscpd tokens and was duplicated.
 */
function decodeSoleCommandWrite(): string {
  expect(mocks.__mocks.mockWrite).toHaveBeenCalledTimes(1);
  const [deviceId, service, characteristic, encoded] = mocks.__mocks.mockWrite.mock.calls[0];
  expect(deviceId).toBe('device-1');
  expect(service).toBe(BLE_UUIDS.BABY_CONTROL_SERVICE);
  expect(characteristic).toBe(BLE_UUIDS.COMMAND_CHARACTERISTIC);
  return atob(encoded);
}

/** Fire the Status monitor callback registered by the subscription under test. */
function emitStatus(base64Value: string): void {
  const callback = mocks.__mocks.mockMonitor.mock.calls[0][3] as (
    error: unknown,
    characteristic: { value?: string | null } | null,
  ) => void;
  callback(null, { value: base64Value });
}

/** Subscribe to wifi provisioning with fresh jest.fn handlers, all returned. */
function subscribeProvisioningHandlers() {
  const onNetworks = jest.fn();
  const onReady = jest.fn();
  const onFailed = jest.fn();
  const sub = ble.subscribeWifiProvisioning('device-1', { onNetworks, onReady, onFailed });
  return { onNetworks, onReady, onFailed, sub };
}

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
    // base64-decode the payload and assert exactly the 4 bytes PING
    const decoded = decodeSoleCommandWrite();
    expect(decoded).toBe(BLE_PAYLOAD_TOKENS.PING);
    expect([...decoded]).toHaveLength(4);
  });

  it('rethrows a dead-link native failure as BleLinkDeadError', async () => {
    // react-native-ble-plx BleErrorCode.DeviceDisconnected (201) — the link
    // itself is gone, the typed signal useDeviceBleSession flips to sleeping on.
    mocks.__mocks.mockWrite.mockRejectedValue(
      Object.assign(new Error('Device device-1 was disconnected'), { errorCode: 201 }),
    );
    await expect(ble.writePing('device-1')).rejects.toBeInstanceOf(ble.BleLinkDeadError);
  });

  it('keeps the original error for a transient native failure', async () => {
    const transient = Object.assign(new Error('Operation timed out'), { errorCode: 0 });
    mocks.__mocks.mockWrite.mockRejectedValue(transient);
    await expect(ble.writePing('device-1')).rejects.toBe(transient);
  });
});

describe('ble service: writeSleep', () => {
  it('writes exactly the 5-byte ASCII SLEEP (base64-encoded)', async () => {
    mocks.__mocks.mockWrite.mockResolvedValue({});
    await ble.writeSleep('device-1');
    // base64-decode the payload and assert exactly the 5 bytes SLEEP
    const decoded = decodeSoleCommandWrite();
    expect(decoded).toBe(BLE_COMMANDS.SLEEP);
    expect([...decoded]).toHaveLength(5);
  });
});

describe('ble service: clock opcodes', () => {
  beforeEach(() => {
    mocks.__mocks.mockWrite.mockResolvedValue({});
  });

  it('writes SET_CLOCK:<utc>,<utc_offset> verbatim (gatt-profile.yaml example)', async () => {
    await ble.setClock('device-1', 1765625400, 60);
    expect(decodeSoleCommandWrite()).toBe('SET_CLOCK:1765625400,60');
  });

  it('writes a negative offset with its sign and no "+" for a positive one', async () => {
    expect(BLE_COMMANDS.SET_CLOCK(1765625400, -300)).toBe('SET_CLOCK:1765625400,-300');
    expect(BLE_COMMANDS.SET_CLOCK(1765625400, 330)).toBe('SET_CLOCK:1765625400,330');
    expect(BLE_COMMANDS.SET_CLOCK(1765625400, 0)).toBe('SET_CLOCK:1765625400,0');
  });

  it('writes the bare GET_CLOCK opcode', async () => {
    await ble.queryClock('device-1');
    expect(decodeSoleCommandWrite()).toBe('GET_CLOCK');
  });

  it('propagates a write failure to the caller (who decides to swallow it)', async () => {
    const gone = new Error('Device disconnected');
    mocks.__mocks.mockWrite.mockRejectedValue(gone);
    await expect(ble.setClock('device-1', 1765625400, 60)).rejects.toBe(gone);
  });
});

describe('ble service: wifi provisioning writers', () => {
  beforeEach(() => {
    mocks.__mocks.mockWrite.mockResolvedValue({});
  });

  it('scanWifi writes exactly the ASCII SCAN_WIFI opcode', async () => {
    await ble.scanWifi('device-1');
    expect(decodeSoleCommandWrite()).toBe(BLE_COMMANDS.SCAN_WIFI);
  });

  it('connectWifi writes CONNECT:<ssid>:<password> with NO colon escaping', async () => {
    // The device splits on the first ':' only (gatt-profile.yaml), so a
    // password containing ':' survives intact and the writer must not escape.
    await ble.connectWifi('device-1', 'HomeNet', 'pa:ss');
    expect(decodeSoleCommandWrite()).toBe('CONNECT:HomeNet:pa:ss');
  });

  it('connectWifi with an empty ssid still emits a malformed CONNECT:', async () => {
    // The device rejects this with WIFI_FAILED before touching the radio
    // (main.cpp empty-SSID guard). The writer does NOT pre-validate.
    await ble.connectWifi('device-1', '', 'pw');
    expect(decodeSoleCommandWrite()).toBe('CONNECT::pw');
  });

  it('queryStatus writes exactly the ASCII STATUS opcode', async () => {
    await ble.queryStatus('device-1');
    expect(decodeSoleCommandWrite()).toBe(BLE_COMMANDS.STATUS);
  });

  it('capturePhoto writes exactly the ASCII CAPTURE opcode', async () => {
    await ble.capturePhoto('device-1');
    expect(decodeSoleCommandWrite()).toBe(BLE_COMMANDS.CAPTURE);
  });

  it.each(['ble', 'wifi'] as const)(
    'switchTransport writes SWITCH:%s (exclusive-energy-modes)',
    async (kind) => {
      await ble.switchTransport('device-1', kind);
      expect(decodeSoleCommandWrite()).toBe(BLE_COMMANDS.SWITCH(kind));
    },
  );
});

describe('ble service: subscribePhotoEvents', () => {
  beforeEach(() => {
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
  });

  it('forwards onPhoto(42) for PHOTO:42 and onFailed for PHOTO_FAILED', () => {
    const onPhoto = jest.fn();
    const onFailed = jest.fn();
    ble.subscribePhotoEvents('device-1', { onPhoto, onFailed });
    emitStatus(btoa('PHOTO:42'));
    emitStatus(btoa('PHOTO_FAILED'));
    emitStatus(btoa('PONG'));
    expect(onPhoto).toHaveBeenCalledTimes(1);
    expect(onPhoto).toHaveBeenCalledWith(42);
    expect(onFailed).toHaveBeenCalledTimes(1);
  });
});

describe('ble service: subscribeWifiProvisioning', () => {
  beforeEach(() => {
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
  });

  it('decodes a NETWORKS:<csv> payload into the SSID list (split on ",")', () => {
    const { onNetworks, onReady, onFailed } = subscribeProvisioningHandlers();
    emitStatus(btoa('NETWORKS:HomeNet,GuestNet,Baby_APT'));
    expect(onNetworks).toHaveBeenCalledTimes(1);
    expect(onNetworks).toHaveBeenCalledWith(['HomeNet', 'GuestNet', 'Baby_APT']);
    expect(onReady).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('tolerates a truncated NETWORKS tail (no chunk reassembly)', () => {
    // gatt-profile.yaml: the device emits exactly ONE NETWORKS: notify,
    // truncated to fit one MTU; the app MUST render the list as-is.
    const { onNetworks } = subscribeProvisioningHandlers();
    emitStatus(btoa('NETWORKS:OneOnly'));
    expect(onNetworks).toHaveBeenCalledWith(['OneOnly']);
  });

  it('decodes an empty NETWORKS: tail to [] (zero networks found)', () => {
    const { onNetworks } = subscribeProvisioningHandlers();
    emitStatus(btoa('NETWORKS:'));
    expect(onNetworks).toHaveBeenCalledWith([]);
  });

  it('forwards WIFI_READY:<ip> slicing on the first ":" so an IPv6 lease survives', () => {
    const { onReady } = subscribeProvisioningHandlers();
    emitStatus(btoa('WIFI_READY:192.168.4.1'));
    expect(onReady).toHaveBeenCalledWith('192.168.4.1');
    emitStatus(btoa('WIFI_READY:fe80::1'));
    expect(onReady).toHaveBeenLastCalledWith('fe80::1');
  });

  it('forwards WIFI_FAILED (exact equality) to onFailed', () => {
    const { onFailed } = subscribeProvisioningHandlers();
    emitStatus(btoa('WIFI_FAILED'));
    expect(onFailed).toHaveBeenCalledTimes(1);
  });

  it('ignores unrelated Status tokens (PONG, LOG_REFUSED_MTU:200, LINK_READY)', () => {
    const { onNetworks, onReady, onFailed } = subscribeProvisioningHandlers();
    emitStatus(btoa('PONG'));
    emitStatus(btoa('LOG_REFUSED_MTU:200'));
    emitStatus(btoa('LINK_READY'));
    // `CONNECTED:<mode>` is NOT a provisioning token — it stays ignored here
    // (the success double-notify's first notify is forwarded separately by
    // `subscribeStatusTokens`).
    emitStatus(btoa('CONNECTED:STA'));
    expect(onNetworks).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('returns the monitor Subscription whose remove() reverses the subscription', () => {
    const { sub } = subscribeProvisioningHandlers();
    expect(sub).toBeDefined();
    expect(typeof sub.remove).toBe('function');
    expect(sub.ready).toBeInstanceOf(Promise);
    sub.remove();
    expect(mocks.__mocks.mockMonitor.mock.results[0].value.remove).toHaveBeenCalled();
  });
});

describe('ble service: subscribeStatusTokens', () => {
  it('forwards exactly the allowlisted Status tokens and ignores everything else', () => {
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

    // The forward set: LINK_READY / PONG / GOING_TO_SLEEP, `CONNECTED:<mode>`
    // (double-notify success path — provisioning traffic is proof-of-life for
    // useDeviceBleSession), TRANSPORT: (v2), SWITCHING:/SWITCH_FAILED:
    // (exclusive-energy-modes switch progress — this allowlist exists ONCE and
    // is shared with the Web Bluetooth arm via subscribeStatus), and the
    // PHOTO tokens. A non-token `LOG_REFUSED_MTU:200` must stay ignored
    // (feature.md §2 — recognise exactly the forward set, drop everything else).
    const forwarded = [
      BLE_PAYLOAD_TOKENS.LINK_READY,
      BLE_PAYLOAD_TOKENS.PONG,
      BLE_PAYLOAD_TOKENS.GOING_TO_SLEEP,
      'CONNECTED:STA',
      'TRANSPORT:idle',
      'SWITCHING:wifi',
      'SWITCH_FAILED:ble',
      'PHOTO:42',
      'PHOTO_FAILED',
      'CAM:light_frequency=hz50',
      'CLOCK:set=1,utc=1765625400,utc_offset=60',
      'CLOCK:set=0',
      // Forwarded verbatim even when malformed: interpreting it is
      // `parseClockToken`'s job, which rejects it there.
      'CLOCK:garbage',
    ];
    forwarded.forEach((token) => emitStatus(btoa(token)));
    emitStatus(btoa('LOG_REFUSED_MTU:200'));
    // Not the CLOCK: token: no colon, or a longer head sharing the prefix.
    emitStatus(btoa('CLOCK'));
    emitStatus(btoa('CLOCKS:set=0'));
    emitStatus(btoa('SET_CLOCK:1765625400,60'));

    expect(onToken).toHaveBeenCalledTimes(forwarded.length);
    forwarded.forEach((token, i) => expect(onToken).toHaveBeenNthCalledWith(i + 1, token));
    expect(onToken).not.toHaveBeenCalledWith('LOG_REFUSED_MTU:200');
  });

  it('returns a StatusSubscription with ready that resolves (native path)', async () => {
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
    const sub = ble.subscribeStatusTokens('device-1', jest.fn());
    expect(sub.remove).toBeDefined();
    await expect(sub.ready).resolves.toBeUndefined();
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
  it('reports the negotiated MTU and ignores unrelated Status payloads', () => {
    const onRefused = jest.fn();
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
    ble.subscribeLogStartRefused('device-1', onRefused);

    emitStatus(btoa(BLE_PAYLOAD_TOKENS.LINK_READY));
    emitStatus(btoa('CONNECTED:wifi'));
    // iOS/CoreBluetooth caps the ATT MTU at 185, below the 256 streaming floor.
    emitStatus(btoa(`${BLE_PAYLOAD_TOKENS.LOG_REFUSED_MTU}:185`));

    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(onRefused).toHaveBeenCalledWith(185);
  });
});

// ---------------------------------------------------------------------------
// Web Bluetooth fakes — shared between the link-recovery fake (any service)
// and the Status-fanout fake (uuid-checked service). One gatt/device factory:
// the two shapes were byte-identical and jscpd flags any two ≥50-token copies.
// ---------------------------------------------------------------------------

type FakeGatt = {
  connected: boolean;
  getPrimaryService: jest.Mock;
  connect: jest.Mock;
  disconnect: jest.Mock;
};

function makeFakeGatt(
  disconnectListeners: (() => void)[],
  resolveService: (uuid: string) => Promise<unknown>,
): FakeGatt {
  // Annotated explicitly: `connect` resolves to `gatt` itself, which TS cannot
  // infer from a self-referential initializer.
  const gatt: FakeGatt = {
    connected: false,
    getPrimaryService: jest.fn(async (uuid: string) => {
      if (!gatt.connected) {
        throw new Error("Failed to execute 'getPrimaryService': GATT Server is disconnected.");
      }
      return resolveService(uuid);
    }),
    connect: jest.fn(async () => {
      gatt.connected = true;
      return gatt;
    }),
    // Chrome fires `gattserverdisconnected` for a local disconnect exactly as
    // it does for a peripheral-initiated drop — the fake must too, or the
    // suppression path goes untested.
    disconnect: jest.fn(() => {
      gatt.connected = false;
      disconnectListeners.forEach((l) => l());
    }),
  };
  return gatt;
}

function makeWebDeviceShell(gatt: FakeGatt, disconnectListeners: (() => void)[]) {
  return {
    id: 'web-device-1',
    name: 'baby',
    gatt,
    addEventListener: jest.fn((_type: string, listener: () => void) => {
      disconnectListeners.push(listener);
    }),
  };
}

async function pickWebDevice(device: unknown): Promise<void> {
  (globalThis as unknown as { navigator: unknown }).navigator = {
    bluetooth: { requestDevice: jest.fn().mockResolvedValue(device) },
  };
  await ble.startScanWeb(jest.fn());
}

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
    const gatt = makeFakeGatt(listeners, async () => service);
    const device = makeWebDeviceShell(gatt, listeners);
    // Simulate the peripheral dropping the link: flip the flag and fire the
    // event the browser would fire.
    const dropLink = () => {
      gatt.connected = false;
      listeners.forEach((l) => l());
    };
    // A `gattserverdisconnected` delivered for a link that has already been
    // replaced: the event is queued as a task, so it can land after a
    // reconnect resolved and the link is live again.
    const emitStaleDisconnect = () => {
      listeners.forEach((l) => l());
    };
    return {
      device,
      gatt,
      getPrimaryService: gatt.getPrimaryService,
      characteristic,
      dropLink,
      emitStaleDisconnect,
    };
  }

  async function pickDevice(fake: ReturnType<typeof makeFakeDevice>) {
    await pickWebDevice(fake.device);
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

  // Some dispatchers (`writePing`, `subscribeDisconnect`) are gated on
  // `Platform.OS === 'web'`; register hooks that flip the shared mock for a
  // describe block and restore it so every native test stays green.
  function useWebPlatform(): void {
    let originalOs: typeof Platform.OS;
    beforeEach(() => {
      originalOs = Platform.OS;
      Platform.OS = 'web';
    });
    afterEach(() => {
      Platform.OS = originalOs;
    });
  }

  describe('writePing (web)', () => {
    useWebPlatform();

    it('fails closed with BleLinkDeadError on a dead link without reconnecting', async () => {
      const fake = makeFakeDevice();
      await pickDevice(fake);
      await ble.connectWeb('web-device-1');
      fake.dropLink();

      await expect(ble.writePing('web-device-1')).rejects.toBeInstanceOf(ble.BleLinkDeadError);
      // connect was only called once during connectWeb — the keep-alive must
      // never re-open a link the sleep path just closed.
      expect(fake.gatt.connect).toHaveBeenCalledTimes(1);
    });
  });

  describe('subscribeDisconnect (web)', () => {
    // Exercises the web branch that fans out the single
    // `gattserverdisconnected` listener installed by `hookDisconnect`.
    useWebPlatform();

    it('dropLink fans out to per-device disconnect subscribers AND clears the cache', async () => {
      const fake = makeFakeDevice();
      await pickDevice(fake);
      await ble.connectWeb('web-device-1');
      // connectWeb installs the listener exactly once via hookDisconnect.
      expect(fake.device.addEventListener).toHaveBeenCalledTimes(1);

      const onDisconnect = jest.fn();
      const sub = ble.subscribeDisconnect('web-device-1', onDisconnect);
      expect(onDisconnect).not.toHaveBeenCalled();

      fake.dropLink();

      expect(onDisconnect).toHaveBeenCalledTimes(1);

      // Cache cleared: a subsequent log-stream write reconnects (the existing
      // regression at ~267-286 keeps verifying no stale-server reuse).
      expect(fake.gatt.connect).toHaveBeenCalledTimes(1);
      await ble.startLogStreamingWeb('web-device-1');
      expect(fake.gatt.connect).toHaveBeenCalledTimes(2);

      // Per-subscriber removal detaches only this callback; a second dropLink
      // fires no further callbacks here (the underlying single listener stays
      // installed, so `addEventListener` is still called exactly once —
      // regression at ~288-301 stays green).
      sub.remove();
      fake.dropLink();
      expect(onDisconnect).toHaveBeenCalledTimes(1);
      expect(fake.device.addEventListener).toHaveBeenCalledTimes(1);
    });

    it('does not report our own disconnect() as a device-initiated drop', async () => {
      // Regression: the Disconnect button / device removal tore the link down
      // locally, Chrome fired `gattserverdisconnected`, and subscribers read it
      // as the peripheral going to sleep — flipping the tile to Zzz.
      const fake = makeFakeDevice();
      await pickDevice(fake);
      await ble.connectWeb('web-device-1');

      const onDisconnect = jest.fn();
      ble.subscribeDisconnect('web-device-1', onDisconnect);

      await ble.disconnectWeb('web-device-1');

      expect(fake.gatt.disconnect).toHaveBeenCalledTimes(1);
      expect(onDisconnect).not.toHaveBeenCalled();

      // The suppression is one-shot: the next drop is the device's own.
      await ble.connectWeb('web-device-1');
      fake.dropLink();
      expect(onDisconnect).toHaveBeenCalledTimes(1);
    });

    it('ignores a stale disconnect event delivered after the link came back', async () => {
      // Regression: `gattserverdisconnected` is dispatched as a task, so an
      // event queued for a superseded link could land after the reconnect
      // resolved — putting a freshly paired device straight into Zzz.
      const fake = makeFakeDevice();
      await pickDevice(fake);
      await ble.connectWeb('web-device-1');
      await ble.startLogStreamingWeb('web-device-1');
      expect(fake.getPrimaryService).toHaveBeenCalledTimes(1);

      const onDisconnect = jest.fn();
      ble.subscribeDisconnect('web-device-1', onDisconnect);

      fake.emitStaleDisconnect();

      expect(onDisconnect).not.toHaveBeenCalled();
      // The live link's cache survived: no reconnect, no re-resolve.
      await ble.startLogStreamingWeb('web-device-1');
      expect(fake.gatt.connect).toHaveBeenCalledTimes(1);
      expect(fake.getPrimaryService).toHaveBeenCalledTimes(1);
    });

    it('supports multiple subscribers per device and each remove only its own callback', async () => {
      const fake = makeFakeDevice();
      await pickDevice(fake);
      await ble.connectWeb('web-device-1');

      const a = jest.fn();
      const b = jest.fn();
      const subA = ble.subscribeDisconnect('web-device-1', a);
      const subB = ble.subscribeDisconnect('web-device-1', b);

      // The disconnect listener was already installed by connectWeb; the
      // subscribers piggy-back on the same single listener.
      expect(fake.device.addEventListener).toHaveBeenCalledTimes(1);

      subA.remove();
      fake.dropLink();

      expect(a).not.toHaveBeenCalled();
      expect(b).toHaveBeenCalledTimes(1);
      subB.remove();
      expect(fake.device.addEventListener).toHaveBeenCalledTimes(1);
    });
  });

  describe('Status fanout (web) across unpair → re-pair', () => {
    useWebPlatform();

    function makeStatusFake() {
      const disconnectListeners: (() => void)[] = [];
      const statusListeners: ((ev: Event) => void)[] = [];
      let dataview: DataView | undefined;

      type StatusCharFake = {
        uuid: string;
        readonly value: DataView | undefined;
        startNotifications: jest.Mock;
        stopNotifications: jest.Mock;
        addEventListener: jest.Mock;
        removeEventListener: jest.Mock;
        emit: (payload: string) => void;
      };

      // Explicit type breaks the circular self-reference in start/stopNotifications.
      const statusChar: StatusCharFake = {
        uuid: BLE_UUIDS.STATUS_CHARACTERISTIC,
        get value() {
          return dataview;
        },
        startNotifications: jest.fn(async () => statusChar),
        stopNotifications: jest.fn(async () => statusChar),
        addEventListener: jest.fn((_t: string, l: (ev: Event) => void) => {
          statusListeners.push(l);
        }),
        removeEventListener: jest.fn((_t: string, l: (ev: Event) => void) => {
          const i = statusListeners.indexOf(l);
          if (i >= 0) {
            statusListeners.splice(i, 1);
          }
        }),
        emit: (payload: string) => {
          const bytes = new TextEncoder().encode(payload);
          dataview = new DataView(bytes.buffer);
          for (const l of [...statusListeners]) {
            l({ target: statusChar } as unknown as Event);
          }
        },
      };

      const commandChar = {
        uuid: BLE_UUIDS.COMMAND_CHARACTERISTIC,
        writeValueWithResponse: jest.fn().mockResolvedValue(undefined),
      };

      const babyService = {
        getCharacteristic: jest.fn(async (uuid: string) => {
          if (uuid === BLE_UUIDS.STATUS_CHARACTERISTIC) {
            return statusChar;
          }
          if (uuid === BLE_UUIDS.COMMAND_CHARACTERISTIC) {
            return commandChar;
          }
          throw new Error('unknown char ' + uuid);
        }),
      };

      const gatt = makeFakeGatt(disconnectListeners, async (uuid: string) => {
        if (uuid === BLE_UUIDS.BABY_CONTROL_SERVICE) {
          return babyService;
        }
        throw new Error('unknown service ' + uuid);
      });

      const device = makeWebDeviceShell(gatt, disconnectListeners);

      return { device, gatt, statusChar, commandChar };
    }

    async function pickStatusDevice(fake: ReturnType<typeof makeStatusFake>) {
      await pickWebDevice(fake.device);
    }

    it('re-arms Status CCCD after disconnect so NETWORKS: reaches the form again', async () => {
      // Regression: unpair left the Status fanout Map entry with an
      // already-resolved `ready` bound to a dead characteristic. Re-pair
      // awaited that stale ready, wrote SCAN_WIFI, and never received
      // NETWORKS: (firmware still logged the notify).
      const fake = makeStatusFake();
      await pickStatusDevice(fake);
      await ble.connectWeb('web-device-1');

      const first = jest.fn();
      const sub1 = ble.subscribeStatusWeb('web-device-1', first);
      await sub1.ready;
      expect(fake.statusChar.startNotifications).toHaveBeenCalledTimes(1);

      fake.statusChar.emit('NETWORKS:HomeNet,GuestNet');
      expect(first).toHaveBeenCalledWith('NETWORKS:HomeNet,GuestNet');

      // User Disconnect — tears GATT and must invalidate the Status fanout.
      await ble.disconnectWeb('web-device-1');
      sub1.remove();

      // Re-pair and subscribe again (form remount after btState connected).
      await ble.connectWeb('web-device-1');
      const second = jest.fn();
      const sub2 = ble.subscribeStatusWeb('web-device-1', second);
      await sub2.ready;

      expect(fake.statusChar.startNotifications).toHaveBeenCalledTimes(2);
      fake.statusChar.emit('NETWORKS:AfterRePair');
      expect(second).toHaveBeenCalledWith('NETWORKS:AfterRePair');
      expect(first).toHaveBeenCalledTimes(1);

      sub2.remove();
    });

    it('does not reuse a zombie fanout when CCCD arm raced a dead link', async () => {
      // If the first arm attempt ran while GATT was down, ready used to resolve
      // with char=null while the Map entry stayed — every later subscribe
      // reused that dead fanout and never called startNotifications.
      const fake = makeStatusFake();
      await pickStatusDevice(fake);
      // Do NOT connect — subscribe while the link is down.
      const dead = jest.fn();
      const subDead = ble.subscribeStatusWeb('web-device-1', dead);
      await subDead.ready;
      expect(fake.statusChar.startNotifications).not.toHaveBeenCalled();
      subDead.remove();

      await ble.connectWeb('web-device-1');
      const live = jest.fn();
      const subLive = ble.subscribeStatusWeb('web-device-1', live);
      await subLive.ready;

      expect(fake.statusChar.startNotifications).toHaveBeenCalledTimes(1);
      fake.statusChar.emit('NETWORKS:Recovered');
      expect(live).toHaveBeenCalledWith('NETWORKS:Recovered');
      subLive.remove();
    });
  });
});

describe('ble service: subscribeDisconnect (native)', () => {
  it('registers manager.onDeviceDisconnected and fires the callback on link drop', () => {
    const subRemove = jest.fn();
    mocks.__mocks.mockOnDeviceDisconnected.mockReturnValue({ remove: subRemove });

    const onDisconnect = jest.fn();
    const sub = ble.subscribeDisconnect('native-device-1', onDisconnect);

    expect(mocks.__mocks.mockOnDeviceDisconnected).toHaveBeenCalledTimes(1);
    expect(mocks.__mocks.mockOnDeviceDisconnected).toHaveBeenCalledWith(
      'native-device-1',
      expect.any(Function),
    );

    const cb = mocks.__mocks.mockOnDeviceDisconnected.mock.calls[0][1] as (
      err: unknown,
      device: unknown,
    ) => void;
    cb(null, null);
    expect(onDisconnect).toHaveBeenCalledTimes(1);

    sub.remove();
    expect(subRemove).toHaveBeenCalledTimes(1);
  });

  it('logs and still fires onDisconnect when ble-plx reports an error', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.__mocks.mockOnDeviceDisconnected.mockReturnValue({ remove: jest.fn() });

    const onDisconnect = jest.fn();
    ble.subscribeDisconnect('native-device-1', onDisconnect);

    const cb = mocks.__mocks.mockOnDeviceDisconnected.mock.calls[0][1] as (
      err: unknown,
      device: unknown,
    ) => void;
    cb(new Error('link lost'), null);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

// keep BleManager referenced so the mocked constructor path is covered
void BleManager;

describe('battery command', () => {
  it('writes GET_BATTERY without arguments', async () => {
    await ble.queryBatteryStatus('device-1');
    expect(decodeSoleCommandWrite()).toBe('GET_BATTERY');
  });
  it('forwards battery tokens through the shared native/web allowlist', () => {
    const onToken = jest.fn();
    mocks.__mocks.mockMonitor.mockReturnValue({ remove: jest.fn() });
    ble.subscribeStatusTokens('device-1', onToken);
    emitStatus(btoa('BATTERY:3920,72,C'));
    expect(onToken).toHaveBeenCalledWith('BATTERY:3920,72,C');
  });
});
