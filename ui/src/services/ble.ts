import { Platform } from 'react-native';
import { BleManager, Device, State, Subscription } from 'react-native-ble-plx';
import {
  BLE_UUIDS,
  BLE_DEVICE_NAME_PREFIX,
  BLE_PAYLOAD_TOKENS,
  BLE_LOG_OPCODES,
} from '@/constants/ble';
import type {
  BluetoothDevice,
  BluetoothRemoteGATTCharacteristic,
  BluetoothRemoteGATTServer,
} from '@/types/web-bluetooth';
import { LogLineReassembler } from '@/types/log-line';

let manager: BleManager | null = null;

type OnDeviceFound = (device: Device) => void;

// ---------------------------------------------------------------------------
// Platform support
// ---------------------------------------------------------------------------

function hasWebBluetooth(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.bluetooth !== 'undefined' &&
    typeof navigator.bluetooth.requestDevice === 'function'
  );
}

export function isBleSupported(): boolean {
  if (Platform.OS === 'ios' || Platform.OS === 'android') {
    return true;
  }
  // web (and any other JS runtime)
  return hasWebBluetooth();
}

// ---------------------------------------------------------------------------
// Native (react-native-ble-plx) implementation
// ---------------------------------------------------------------------------

function getManager(): BleManager | null {
  if (!isBleSupported() || Platform.OS === 'web') {
    return null;
  }
  if (!manager) {
    manager = new BleManager();
  }
  return manager;
}

export function initialize(): BleManager {
  const mgr = getManager();
  if (!mgr) {
    throw new Error('BLE is not available on this platform');
  }
  return mgr;
}

export function getState(): Promise<State> {
  const mgr = getManager();
  if (!mgr) {
    return Promise.resolve(State.Unsupported);
  }
  return mgr.state();
}

export async function startScan(onDeviceFound: OnDeviceFound): Promise<void> {
  if (Platform.OS === 'web') {
    return startScanWeb(onDeviceFound);
  }

  const mgr = getManager();
  if (!mgr) {
    return;
  }
  mgr.startDeviceScan(null, null, (error, device) => {
    if (error) {
      console.error('BLE scan error:', error);
      return;
    }
    if (device?.name?.startsWith(BLE_DEVICE_NAME_PREFIX)) {
      onDeviceFound(device);
    }
  });
}

export function stopScan(): void {
  if (Platform.OS === 'web') {
    return;
  }
  if (!manager) {
    return;
  }
  manager.stopDeviceScan();
}

export async function connect(deviceId: string): Promise<Device> {
  if (Platform.OS === 'web') {
    return connectWeb(deviceId) as unknown as Promise<Device>;
  }
  const mgr = initialize();
  const device = await mgr.connectToDevice(deviceId);
  await device.discoverAllServicesAndCharacteristics();
  return device;
}

export async function disconnect(deviceId: string): Promise<void> {
  if (Platform.OS === 'web') {
    return disconnectWeb(deviceId);
  }
  const mgr = initialize();
  await mgr.cancelDeviceConnection(deviceId);
}

export async function sendCommand(deviceId: string, command: string): Promise<void> {
  if (Platform.OS === 'web') {
    return sendCommandWeb(deviceId, command);
  }
  const mgr = initialize();
  await mgr.writeCharacteristicWithResponseForDevice(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.COMMAND_CHARACTERISTIC,
    btoa(command),
  );
}

export function subscribeStatus(
  deviceId: string,
  callback: (payload: string) => void,
): Subscription {
  if (Platform.OS === 'web') {
    return subscribeStatusWeb(deviceId, callback) as unknown as Subscription;
  }
  const mgr = initialize();
  return mgr.monitorCharacteristicForDevice(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.STATUS_CHARACTERISTIC,
    (error, characteristic) => {
      if (error) {
        console.error('BLE monitor error:', error);
        return;
      }
      if (characteristic?.value) {
        callback(atob(characteristic.value));
      }
    },
  );
}

export async function readFirmwareRevision(deviceId: string): Promise<string> {
  if (Platform.OS === 'web') {
    return readFirmwareRevisionWeb(deviceId);
  }
  const mgr = initialize();
  const characteristic = await mgr.readCharacteristicForDevice(
    deviceId,
    BLE_UUIDS.DEVICE_INFO_SERVICE,
    BLE_UUIDS.FIRMWARE_REVISION_CHARACTERISTIC,
  );
  return characteristic.value ? atob(characteristic.value) : '';
}

export async function writePing(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_PAYLOAD_TOKENS.PING);
}

export function subscribeStatusTokens(
  deviceId: string,
  onToken: (token: string) => void,
): Subscription {
  return subscribeStatus(deviceId, (payload) => {
    if (payload === BLE_PAYLOAD_TOKENS.LINK_READY || payload === BLE_PAYLOAD_TOKENS.PONG) {
      onToken(payload);
    }
  });
}

// ---------------------------------------------------------------------------
// BLE pairing + log streaming (feature: BLE logs pairing)
//
// Log Control opcodes (NORMATIVE, see feature.md §2 + gatt-profile.yaml):
//   START = 0x01, STOP = 0x00. Writes use the write-without-response class.
// Log Stream framing: exactly one UTF-8 '\n'-terminated JSON line per notify;
// over-cap lines are truncated+tterminated. App buffers ≤ BLE_LOG_LINE_MAX.
// ---------------------------------------------------------------------------

/** Encode a single uint8 opcode as the base64 payload expected by ble-plx. */
function opcodeToBase64(opcode: number): string {
  return btoa(String.fromCharCode(opcode));
}

/** Decode a base64 notification payload (ble-plx) into its raw bytes. */
function base64ToBytes(payload: string): Uint8Array {
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Write one Log Control opcode (native). Shared by start/stop. */
async function writeLogControl(deviceId: string, opcode: number): Promise<void> {
  const mgr = initialize();
  await mgr.writeCharacteristicWithoutResponseForDevice(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.LOG_CONTROL_CHARACTERISTIC,
    opcodeToBase64(opcode),
  );
}

/**
 * Lightweight BLE pairing for the BLE transport — the Wi-Fi transports keep the
 * HTTP reachability check. Connects, discovers services/characteristics and
 * (Android-only) requests an MTU of 512 as a fallback; the device is responsible
 * for negotiating MTU per feature.md §2.
 *
 * NOTE: this is a GATT connect, NOT BLE bonding — no link-layer security is
 * established (see the SECURITY note in contracts/ble/gatt-profile.yaml).
 */
export async function pairDevice(deviceId: string): Promise<Device> {
  if (Platform.OS === 'web') {
    return connectWeb(deviceId) as unknown as Promise<Device>;
  }
  // Reuse `connect` for the connect+discover sequence, then add the Android-only
  // MTU fallback (decision #5) and cache the live `Device` for the log-stream
  // helpers. iOS does not allow the central to request an MTU; the device sets it.
  const device = await connect(deviceId);
  if (Platform.OS === 'android') {
    try {
      await device.requestMTU(512);
    } catch {
      // The device negotiates MTU independently; treat a refusal as a no-op.
    }
  }
  return device;
}

/** Begin streaming: write START (0x01) to the Log Control characteristic. */
export async function startLogStreaming(deviceId: string): Promise<void> {
  if (Platform.OS === 'web') {
    return startLogStreamingWeb(deviceId);
  }
  return writeLogControl(deviceId, BLE_LOG_OPCODES.START);
}

/** Halt streaming: write STOP (0x00) to the Log Control characteristic. */
export async function stopLogStreaming(deviceId: string): Promise<void> {
  if (Platform.OS === 'web') {
    return stopLogStreamingWeb(deviceId);
  }
  return writeLogControl(deviceId, BLE_LOG_OPCODES.STOP);
}

/**
 * Subscribe to Log Stream notifications and emit each reassembled UTF-8 log line
 * (trailing '\n' stripped, truncated at the byte cap). One `LogLineReassembler`
 * per subscription buffers partial fragments across notifications; the same
 * reassembler backs the Web path, so both transports decode identically.
 * Returns a `Subscription` whose `remove()` halts notifications.
 */
export function subscribeLogStream(deviceId: string, onLine: (line: string) => void): Subscription {
  if (Platform.OS === 'web') {
    return subscribeLogStreamWeb(deviceId, onLine) as unknown as Subscription;
  }
  const mgr = initialize();
  const reassembler = new LogLineReassembler();
  return mgr.monitorCharacteristicForDevice(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.LOG_STREAM_CHARACTERISTIC,
    (error, characteristic) => {
      if (error) {
        console.error('BLE Log Stream monitor error:', error);
        return;
      }
      if (characteristic?.value) {
        reassembler.push(base64ToBytes(characteristic.value)).forEach(onLine);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// Web (Web Bluetooth API) implementation
//
// Web Bluetooth has no continuous background scan — `navigator.bluetooth.requestDevice`
// opens the browser's native device picker and returns a single `BluetoothDevice`
// once the user selects one (and rejects if the user cancels). To preserve the
// scan-callback shape used by `useBleScan`, we map a resolved `requestDevice` call
// to a single `onDeviceFound` invocation; a cancellation is a no-op.
//
// Per-device GATT server and cached characteristics live in `webDevices` so that
// subsequent `connect/read/write/subscribe/disconnect` calls (which receive only
// `deviceId`) can resolve the same `BluetoothDevice`.
// ---------------------------------------------------------------------------

type WebDeviceEntry = {
  device: BluetoothDevice;
  server?: BluetoothRemoteGATTServer;
  chars: Map<string, BluetoothRemoteGATTCharacteristic>;
  disconnectHooked?: boolean;
};

const webDevices = new Map<string, WebDeviceEntry>();
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function peekChar(server: BluetoothRemoteGATTServer, service: string, characteristic: string) {
  return server.getPrimaryService(service).then((svc) => svc.getCharacteristic(characteristic));
}

/**
 * Drop our cached view of the link when the peripheral goes away.
 *
 * The device disconnects on its own — deep sleep, the 2-minute advertising
 * window, the idle timeout — with no call from us. Web Bluetooth invalidates
 * every service and characteristic object obtained over a GATT link the moment
 * that link drops, but `entry.server` stayed truthy and `entry.chars` kept
 * handing back dead objects, so the next call surfaced as
 * "getPrimaryService ... GATT Server is disconnected". The native transport has
 * no equivalent hole: ble-plx tracks connection state itself.
 */
function hookDisconnect(entry: WebDeviceEntry): void {
  if (entry.disconnectHooked) {
    return;
  }
  entry.disconnectHooked = true;
  entry.device.addEventListener('gattserverdisconnected', () => {
    entry.server = undefined;
    entry.chars.clear();
  });
}

/**
 * Resolve a live GATT server, reconnecting if the link has dropped. Re-calling
 * `gatt.connect()` needs no fresh user gesture once the device has been granted
 * through the chooser, and every caller here is already behind one.
 */
async function ensureConnected(entry: WebDeviceEntry): Promise<BluetoothRemoteGATTServer> {
  if (entry.server?.connected) {
    return entry.server;
  }
  if (!entry.device.gatt) {
    throw new Error('Selected device has no GATT server');
  }
  // Anything cached was obtained over the dead link and is now invalid.
  entry.chars.clear();
  hookDisconnect(entry);
  entry.server = await entry.device.gatt.connect();
  return entry.server;
}

async function getCharacteristic(
  entry: WebDeviceEntry,
  service: string,
  characteristic: string,
): Promise<BluetoothRemoteGATTCharacteristic> {
  const key = `${service}:${characteristic}`;
  // Resolve the server first: a reconnect clears the cache, so reading it any
  // earlier could return a characteristic bound to the previous link.
  const server = await ensureConnected(entry);
  const cached = entry.chars.get(key);
  if (cached) {
    return cached;
  }
  const char = await peekChar(server, service, characteristic);
  entry.chars.set(key, char);
  return char;
}

export async function startScanWeb(onDeviceFound: OnDeviceFound): Promise<void> {
  if (!hasWebBluetooth()) {
    return;
  }
  let picked: BluetoothDevice;
  try {
    picked = await navigator.bluetooth!.requestDevice({
      filters: [{ namePrefix: BLE_DEVICE_NAME_PREFIX }],
      optionalServices: [BLE_UUIDS.BABY_CONTROL_SERVICE, BLE_UUIDS.DEVICE_INFO_SERVICE],
    });
  } catch (err) {
    // User cancelled the native picker: `NotFoundError` / `AbortError`. Treat as
    // an empty scan — `useBleScan` will simply report zero devices.
    if (
      err instanceof DOMException &&
      (err.name === 'NotFoundError' || err.name === 'AbortError')
    ) {
      return;
    }
    console.error('Web Bluetooth requestDevice error:', err);
    return;
  }
  webDevices.set(picked.id, { device: picked, chars: new Map() });
  // Minimal Device-shaped object: useBleScan reads only id + name; DevicesSheet
  // additionally reads localName + rssi via createDeviceFromBle.
  onDeviceFound({
    id: picked.id,
    name: picked.name ?? null,
    localName: picked.name ?? undefined,
    rssi: undefined,
  } as unknown as Device);
}

export async function connectWeb(deviceId: string): Promise<BluetoothDevice> {
  const entry = webDevices.get(deviceId);
  if (!entry) {
    throw new Error(`Unknown Web Bluetooth device: ${deviceId}`);
  }
  await ensureConnected(entry);
  return entry.device;
}

export async function disconnectWeb(deviceId: string): Promise<void> {
  const entry = webDevices.get(deviceId);
  if (!entry) {
    return;
  }
  entry.server?.disconnect();
  entry.server = undefined;
  entry.chars.clear();
  webDevices.delete(deviceId);
}

export async function readFirmwareRevisionWeb(deviceId: string): Promise<string> {
  const entry = webDevices.get(deviceId);
  // Only the absence of an entry means "never paired". A dropped link is
  // recoverable and getCharacteristic reconnects through ensureConnected.
  if (!entry) {
    throw new Error('Device not connected');
  }
  const char = await getCharacteristic(
    entry,
    BLE_UUIDS.DEVICE_INFO_SERVICE,
    BLE_UUIDS.FIRMWARE_REVISION_CHARACTERISTIC,
  );
  const value = await char.readValue();
  return decoder.decode(value);
}

export async function sendCommandWeb(deviceId: string, command: string): Promise<void> {
  const entry = webDevices.get(deviceId);
  if (!entry) {
    throw new Error('Device not connected');
  }
  const char = await getCharacteristic(
    entry,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.COMMAND_CHARACTERISTIC,
  );
  await char.writeValueWithResponse(encoder.encode(command));
}

// Shared Web Bluetooth notify-subscriber. Resolves the characteristic, starts
// notifications, decodes each `DataView` via `decode`, and returns a handle
// whose `remove()` reverses the subscription. Used by `subscribeStatusWeb`
// (Status char) and `subscribeLogStreamWeb` (Log Stream char).
function subscribeNotificationWeb(
  deviceId: string,
  service: string,
  characteristic: string,
  decode: (value: DataView) => void,
  errorTag: string,
): { remove: () => void } {
  let removed = false;
  let target: BluetoothRemoteGATTCharacteristic | null = null;
  const handler = (event: Event) => {
    const char = event.target as BluetoothRemoteGATTCharacteristic | null;
    if (char?.value) {
      decode(char.value);
    }
  };

  void (async () => {
    const entry = webDevices.get(deviceId);
    if (!entry) {
      return;
    }
    try {
      const char = await getCharacteristic(entry, service, characteristic);
      target = char;
      if (!removed) {
        char.addEventListener('characteristicvaluechanged', handler);
        await char.startNotifications();
      } else {
        await char.stopNotifications();
      }
    } catch (err) {
      console.error(`Web Bluetooth ${errorTag} error:`, err);
    }
  })();

  return {
    remove: () => {
      removed = true;
      if (target) {
        target.removeEventListener('characteristicvaluechanged', handler);
        target.stopNotifications().catch(() => {});
      }
    },
  };
}

export function subscribeStatusWeb(
  deviceId: string,
  callback: (payload: string) => void,
): { remove: () => void } {
  return subscribeNotificationWeb(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.STATUS_CHARACTERISTIC,
    (value) => callback(decoder.decode(value)),
    'startNotifications',
  );
}

// Shared helper for the two Log Control opcode writes. The characteristic
// advertises both write classes (gatt-profile.yaml), so prefer the
// write-without-response form the contract pins and fall back to the
// with-response form when the browser omits the optional API or the peripheral
// rejects it — a rejected opcode would otherwise silently never reach the device.
async function writeLogControlWeb(deviceId: string, opcode: number): Promise<void> {
  const entry = webDevices.get(deviceId);
  if (!entry) {
    throw new Error('Device not connected');
  }
  const char = await getCharacteristic(
    entry,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.LOG_CONTROL_CHARACTERISTIC,
  );
  const payload = new Uint8Array([opcode]);
  if (char.writeValueWithoutResponse) {
    try {
      await char.writeValueWithoutResponse(payload);
      return;
    } catch (err) {
      console.warn('Log Control write-without-response rejected, retrying:', err);
    }
  }
  const write = char.writeValueWithResponse ?? char.writeValue;
  await write.call(char, payload);
}

export function startLogStreamingWeb(deviceId: string): Promise<void> {
  return writeLogControlWeb(deviceId, BLE_LOG_OPCODES.START);
}

export function stopLogStreamingWeb(deviceId: string): Promise<void> {
  return writeLogControlWeb(deviceId, BLE_LOG_OPCODES.STOP);
}

export function subscribeLogStreamWeb(
  deviceId: string,
  callback: (payload: string) => void,
): { remove: () => void } {
  // Same reassembler as the native path — one decode pipeline for both
  // transports, so framing and the byte cap can never diverge per platform.
  const reassembler = new LogLineReassembler();
  return subscribeNotificationWeb(
    deviceId,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.LOG_STREAM_CHARACTERISTIC,
    (value) => {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      reassembler.push(bytes).forEach(callback);
    },
    'Log Stream startNotifications',
  );
}
