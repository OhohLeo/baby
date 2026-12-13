import { Platform } from 'react-native';
import { BleManager, Device, State, Subscription } from 'react-native-ble-plx';
import {
  BLE_UUIDS,
  BLE_DEVICE_NAME_PREFIX,
  BLE_COMMANDS,
  BLE_PAYLOAD_TOKENS,
  BLE_LOG_OPCODES,
} from '@/constants/ble';
import type {
  BluetoothDevice,
  BluetoothRemoteGATTCharacteristic,
  BluetoothRemoteGATTServer,
} from '@/types/web-bluetooth';
import { LogLineReassembler } from '@/types/log-line';
import { parsePhotoToken } from '@/utils/photos';

let manager: BleManager | null = null;

/**
 * Status-characteristic subscription with a `ready` promise that resolves once
 * notifications are actually enabled (CCCD written). Callers that write a
 * command expecting a Status reply (e.g. SCAN_WIFI → NETWORKS:) MUST await
 * `ready` before the write, otherwise the notify can race past an unsubscribed
 * CCCD — which is exactly what stuck the manual Wi-Fi form on "Scanning…".
 */
export type StatusSubscription = {
  remove: () => void;
  ready: Promise<void>;
};

type OnDeviceFound = (device: Device) => void;

/**
 * Thrown by `writePing` when the write failed because the GATT link is already
 * gone (deep-sleep teardown, abrupt disconnect) — the typed signal
 * `useDeviceBleSession` uses to flip the tile to `'sleeping'` and stop
 * polling. Transient write failures keep their original error type and the
 * heartbeat keeps retrying those.
 */
export class BleLinkDeadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BleLinkDeadError';
  }
}

// react-native-ble-plx `BleErrorCode` values that mean the link itself is
// gone: 201 DeviceDisconnected, 205 DeviceNotConnected. Checked structurally
// (numeric `errorCode` field) rather than via `instanceof BleError` so the
// jest module mock does not need to export the class.
const NATIVE_DEAD_LINK_ERROR_CODES: ReadonlySet<number> = new Set([201, 205]);

function isNativeDeadLinkError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'errorCode' in err &&
    NATIVE_DEAD_LINK_ERROR_CODES.has((err as { errorCode: number }).errorCode)
  );
}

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
): StatusSubscription {
  if (Platform.OS === 'web') {
    return subscribeStatusWeb(deviceId, callback);
  }
  const mgr = initialize();
  const sub = mgr.monitorCharacteristicForDevice(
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
  // Native ble-plx enables the CCCD as part of monitorCharacteristicForDevice;
  // treat the subscription as ready immediately so callers can await uniformly.
  return { remove: () => sub.remove(), ready: Promise.resolve() };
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
  if (Platform.OS === 'web') {
    return writePingWeb(deviceId);
  }
  try {
    await sendCommand(deviceId, BLE_PAYLOAD_TOKENS.PING);
  } catch (err) {
    if (isNativeDeadLinkError(err)) {
      throw new BleLinkDeadError(err instanceof Error ? err.message : String(err));
    }
    throw err;
  }
}

/**
 * Subscribe to BLE link disconnect events (Objection 2 — UI side).
 *
 * Native: registers `manager.onDeviceDisconnected(deviceId, …)`, the
 * event-based disconnect signal the heartbeat needs to stop hammering a dead
 * link. Returns the ble-plx `Subscription` whose `remove()` reverses it.
 *
 * Web: registers a per-device callback that the existing
 * `gattserverdisconnected` listener in `hookDisconnect` fans out to (in
 * addition to clearing the GATT cache, preserving the regression test at
 * `ble.test.ts:264-277`). Multiple subscribers per device are supported; each
 * `Subscription.remove()` removes only its own callback.
 */
export function subscribeDisconnect(deviceId: string, onDisconnect: () => void): Subscription {
  if (Platform.OS === 'web') {
    return subscribeDisconnectWeb(deviceId, onDisconnect) as unknown as Subscription;
  }
  const mgr = initialize();
  return mgr.onDeviceDisconnected(deviceId, (err, _device) => {
    if (err) {
      console.warn('BLE onDeviceDisconnected error:', err);
    }
    onDisconnect();
  });
}

/**
 * Manual sleep request — feature.md §2. The device runs the same sleep sequence
 * as the inactivity-timeout path (emit `GOING_TO_SLEEP`, flush, deep-sleep). No
 * user-facing affordance ships in this feature (`ui_spec.md` §4 `SLEEP` scope
 * decision); the helper exists so the constant is not dead code and a follow-up
 * control can call it.
 */
export async function writeSleep(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.SLEEP);
}

export function subscribeStatusTokens(
  deviceId: string,
  onToken: (token: string) => void,
): StatusSubscription {
  return subscribeStatus(deviceId, (payload) => {
    if (
      payload === BLE_PAYLOAD_TOKENS.LINK_READY ||
      payload === BLE_PAYLOAD_TOKENS.PONG ||
      payload === BLE_PAYLOAD_TOKENS.GOING_TO_SLEEP
    ) {
      onToken(payload);
      return;
    }
    // `CONNECTED:<mode>` (success-path first notify) is forwarded so
    // `useDeviceBleSession`'s `linkProven` heuristic counts provisioning
    // traffic as proof-of-life. Prefix match — the payload carries a mode
    // argument (`CONNECTED:STA` / `CONNECTED:AP`). The argument is discarded
    // here; the IP follows on the `WIFI_READY:` notify.
    if (payload.startsWith(`${BLE_PAYLOAD_TOKENS.CONNECTED}:`)) {
      onToken(payload);
      return;
    }
    // v2 query reply — forwarded so the session can update the transport.
    if (payload.startsWith(`${BLE_PAYLOAD_TOKENS.TRANSPORT}:`)) {
      onToken(payload);
      return;
    }
    // Connection-mode switch progress (exclusive-energy-modes) — forwarded so the
    // session can mirror `connectionSwitch` state (blink / failure surface). This
    // allowlist exists ONCE: the Web Bluetooth arm shares it via
    // `subscribeStatus` → `subscribeStatusWeb`, so both platforms get these.
    // NOTE: SWITCH_FAILED is checked before SWITCHING would not matter — the
    // prefixes are disjoint — but keep them together for readability.
    if (
      payload.startsWith(`${BLE_PAYLOAD_TOKENS.SWITCHING}:`) ||
      payload.startsWith(`${BLE_PAYLOAD_TOKENS.SWITCH_FAILED}:`)
    ) {
      onToken(payload);
      return;
    }
    // Photo capture tokens — forwarded so the always-mounted session can
    // persist the latest id and push a Notification Center entry, and so
    // capture traffic counts toward `linkProven`.
    if (
      payload === BLE_PAYLOAD_TOKENS.PHOTO_FAILED ||
      payload.startsWith(`${BLE_PAYLOAD_TOKENS.PHOTO}:`)
    ) {
      onToken(payload);
      return;
    }
    // Camera settings — the reply to GET_CAM and to an accepted SET_CAM:.
    // Forwarded like any other reply; a REJECTED write sends nothing at all,
    // so there is deliberately no failure token to allowlist here.
    if (
      payload.startsWith(`${BLE_PAYLOAD_TOKENS.CAM}:`) ||
      payload.startsWith(`${BLE_PAYLOAD_TOKENS.BATTERY}:`)
    ) {
      onToken(payload);
      return;
    }
    // Device clock — the reply to GET_CLOCK and to an accepted SET_CLOCK:.
    // Same shape as CAM: above: a rejected set sends nothing.
    if (payload.startsWith(`${BLE_PAYLOAD_TOKENS.CLOCK}:`)) {
      onToken(payload);
    }
  });
}

/**
 * Ask the device for its camera settings; it replies with one `CAM:<csv>`
 * notify, delivered through the Status subscription like every other reply.
 */
export async function queryCameraSettings(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.GET_CAM);
}

/**
 * Change ONE camera setting. The device answers an accepted write with
 * `CAM:<csv>` and a rejected one with SILENCE, so this resolving means only
 * that the write reached the device — never that it was applied. The caller
 * confirms by the `CAM:` notify arriving, or by a follow-up `GET_CAM`.
 */
export async function writeCameraSetting(
  deviceId: string,
  key: string,
  value: string | number,
): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.SET_CAM(key, value));
}

/**
 * Hand the device the phone's clock. Like `writeCameraSetting`, resolving means
 * only that the write reached the device: an accepted set is echoed by one
 * `CLOCK:<csv>` notify, a rejected one by silence. Callers fire and forget.
 */
export async function setClock(deviceId: string, utc: number, utcOffset: number): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.SET_CLOCK(utc, utcOffset));
}

/** Non-mutating clock read; the device replies with one `CLOCK:<csv>` notify. */
export async function queryClock(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.GET_CLOCK);
}

/** Non-mutating STATUS query; device replies with `TRANSPORT:<kind>`. */
export async function queryStatus(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.STATUS);
}

// ---------------------------------------------------------------------------
// Wi-Fi provisioning over BLE (feature: Smart Wi-Fi configuration over BLE).
//
// Three Command writers + one Status subscription. The native path reuses
// `sendCommand` / `subscribeStatus`; the Web Bluetooth path is covered for
// free via `sendCommandWeb` / `subscribeStatusWeb` — there is no
// web-specialised code here. NORMATIVE contract in feature.md §2 +
// contracts/ble/gatt-profile.yaml: `CONNECT:<ssid>:<password>` splits on the
// first `:` only, `NETWORKS:<csv>` is one truncated notification the app MUST
// tolerate, and the success double-notify is `CONNECTED:<mode>` then
// `WIFI_READY:<ip>`; the failure path is a single `WIFI_FAILED`.
// ---------------------------------------------------------------------------

/** One-shot Wi-Fi scan; results arrive on a follow-up `NETWORKS:<csv>` notify. */
export async function scanWifi(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.SCAN_WIFI);
}

/**
 * Connect the device to a Station. The template literal does NOT escape `:` —
 * the device splits on the first `:` only, so a password containing `:`
 * survives intact. SSIDs may not contain `:`.
 */
export async function connectWifi(deviceId: string, ssid: string, password: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.CONNECT(ssid, password));
}

/**
 * Tell the device to join a hotspot THIS PHONE is hosting.
 *
 * Note the SEPARATOR: `HOTSPOT:` splits on the FIRST `,` while `CONNECT:`
 * splits on the first `:`. That inconsistency is deliberate and pinned in
 * contracts/ble/gatt-profile.yaml — do not "unify" it here without changing the
 * firmware parser in the same commit.
 */
export async function startHotspot(
  deviceId: string,
  ssid: string,
  password: string,
): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.HOTSPOT(ssid, password));
}

/** Capture one photo now; result arrives as `PHOTO:<id>` or `PHOTO_FAILED`. */
export async function capturePhoto(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.CAPTURE);
}

/**
 * Request an active-transport switch (`SWITCH:<kind>`, exclusive-energy-modes).
 * Progress arrives on Status: `SWITCHING:<kind>`, then `TRANSPORT:<kind>` on
 * success (after which, for `'wifi'`, the device fully tears BLE down — the
 * central disconnect is EXPECTED) or `SWITCH_FAILED:<kind>` on failure.
 */
export async function switchTransport(deviceId: string, kind: 'ble' | 'wifi'): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.SWITCH(kind));
}

export interface PhotoEventHandlers {
  onPhoto: (id: number) => void;
  onFailed: () => void;
}

/**
 * Subscribe to photo Status tokens. Await `ready` before writing `CAPTURE`
 * (same CCCD race as `SCAN_WIFI` → `NETWORKS:`).
 */
export function subscribePhotoEvents(
  deviceId: string,
  handlers: PhotoEventHandlers,
): StatusSubscription {
  return subscribeStatus(deviceId, (payload) => {
    const event = parsePhotoToken(payload);
    if (event === null) {
      return;
    }
    if (event.kind === 'photo') {
      handlers.onPhoto(event.id);
      return;
    }
    handlers.onFailed();
  });
}

/**
 * Handlers for {@link subscribeWifiProvisioning}. `onNetworks([])` means zero
 * networks were found (the literal `NETWORKS:` tail); `onReady(ip)` carries
 * the device's real current IP; `onFailed()` is the single-notify failure path
 * or, from the caller's perspective, the client-side timeout fallback.
 */
export interface WifiProvisioningHandlers {
  onNetworks: (ssids: string[]) => void;
  onReady: (ip: string) => void;
  onFailed: () => void;
}

/**
 * Subscribe to the Wi-Fi-provisioning Status stream. Decodes the three
 * provisioning tokens and ignores every other Status payload (the existing
 * `subscribeStatusTokens` rule). `NETWORKS:` is split on `,` (the CSV
 * separator, per gatt-profile.yaml) and `filter(Boolean)` collapses the empty
 * tail to `[]`; `WIFI_READY:` is sliced on the first `:` only so an IPv6 lease
 * (`fe80::1`) survives intact; `WIFI_FAILED` is matched exactly.
 *
 * Returns a {@link StatusSubscription}; await `ready` before writing commands
 * that expect a Status reply. `remove()` reverses this subscriber only (web
 * Status CCCD is shared/refcounted across session + the manual Wi-Fi form).
 */
export function subscribeWifiProvisioning(
  deviceId: string,
  handlers: WifiProvisioningHandlers,
): StatusSubscription {
  const networksPrefix = `${BLE_PAYLOAD_TOKENS.NETWORKS}:`;
  const wifiReadyPrefix = `${BLE_PAYLOAD_TOKENS.WIFI_READY}:`;
  return subscribeStatus(deviceId, (payload) => {
    if (payload.startsWith(networksPrefix)) {
      const tail = payload.slice(networksPrefix.length);
      const ssids = tail.split(',').filter(Boolean);
      handlers.onNetworks(ssids);
      return;
    }
    if (payload.startsWith(wifiReadyPrefix)) {
      // `indexOf` (not `split`) — a single first-`:` strip leaves any `:` in
      // an IPv6 lease intact, mirroring `subscribeLogStartRefused`. The 9-byte
      // `WIFI_READY:` device prefix is already gone via `startsWith` above;
      // `slice(i + 1)` defends against a future token rename that adds a
      // second `:` to the prefix.
      const i = payload.indexOf(':');
      const ip = payload.slice(i + 1);
      handlers.onReady(ip);
      return;
    }
    if (payload === BLE_PAYLOAD_TOKENS.WIFI_FAILED) {
      handlers.onFailed();
    }
  });
}

/**
 * Watch Status for the device refusing a START opcode over the MTU floor.
 *
 * Log Control is write-without-response-class, so a refusal is invisible on the
 * write path — the app would otherwise show "Streaming" with an empty view
 * forever. That is the guaranteed outcome on iOS, where CoreBluetooth caps the
 * ATT MTU at 185 and the central cannot request more (`pairDevice` only calls
 * `requestMTU` on Android). `negotiatedMtu` is NaN if the device omits it.
 */
export function subscribeLogStartRefused(
  deviceId: string,
  onRefused: (negotiatedMtu: number) => void,
): StatusSubscription {
  const prefix = `${BLE_PAYLOAD_TOKENS.LOG_REFUSED_MTU}:`;
  return subscribeStatus(deviceId, (payload) => {
    if (payload.startsWith(prefix)) {
      onRefused(Number.parseInt(payload.slice(prefix.length), 10));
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
  /** In-flight `gatt.connect()`, shared by concurrent `ensureConnected` callers. */
  connecting?: Promise<BluetoothRemoteGATTServer>;
  /** Per-device disconnect subscribers — fanned out from the single `gattserverdisconnected` listener. */
  disconnectCallbacks?: Set<() => void>;
  /**
   * Set while we tear the link down ourselves (Disconnect button, device
   * removal, post-sleep cleanup). Chrome fires `gattserverdisconnected` for a
   * local `gatt.disconnect()` exactly as it does for a peripheral-initiated
   * drop, and subscribers must not read our own teardown as the device going
   * to sleep. Cleared by the listener that consumes it, and on every fresh
   * connect so a suppressed event that never arrives cannot swallow the next
   * genuine drop.
   */
  suppressDisconnectFanout?: boolean;
};

const webDevices = new Map<string, WebDeviceEntry>();
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function peekChar(server: BluetoothRemoteGATTServer, service: string, characteristic: string) {
  return server.getPrimaryService(service).then((svc) => svc.getCharacteristic(characteristic));
}

/**
 * Resolve a cached Web Bluetooth device handle.
 *
 * Unlike native BLE (reconnect by MAC/id), Web Bluetooth only exposes a live
 * `BluetoothDevice` after `requestDevice` / `getDevices`. Disconnect must NOT
 * drop that handle — otherwise Connect after Disconnect throws
 * "Unknown Web Bluetooth device". After a page reload the in-memory map is
 * empty; `getDevices()` rehydrates previously permitted devices for this origin.
 */
async function resolveWebEntry(deviceId: string): Promise<WebDeviceEntry> {
  const cached = webDevices.get(deviceId);
  if (cached) {
    return cached;
  }

  const getDevices = navigator.bluetooth?.getDevices;
  if (typeof getDevices === 'function') {
    try {
      const granted = await getDevices.call(navigator.bluetooth);
      for (const device of granted) {
        if (!webDevices.has(device.id)) {
          webDevices.set(device.id, { device, chars: new Map() });
        }
      }
    } catch (err) {
      console.warn('Web Bluetooth getDevices failed:', err);
    }
  }

  const rehydrated = webDevices.get(deviceId);
  if (rehydrated) {
    return rehydrated;
  }

  throw new Error(`Unknown Web Bluetooth device: ${deviceId}`);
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
 *
 * The shared Status CCCD fanout must be invalidated here too: its
 * `characteristic` object dies with the link, but the Map entry (and an
 * already-resolved `ready`) used to survive. Re-pair then awaited that stale
 * `ready`, wrote SCAN_WIFI, and never heard NETWORKS: — the manual Wi-Fi form stuck on
 * "Scanning…" while firmware still logged the notify.
 */
function hookDisconnect(entry: WebDeviceEntry): void {
  if (entry.disconnectHooked) {
    return;
  }
  entry.disconnectHooked = true;
  entry.device.addEventListener('gattserverdisconnected', () => {
    // `gattserverdisconnected` is delivered as a task, so an event queued for a
    // link we have already replaced can land after the reconnect resolved.
    // Acting on it would clear the *live* link's cache and tell subscribers the
    // device dropped while it is plainly connected — which showed up as a
    // freshly paired device jumping straight to the sleeping (Zzz) tile.
    if (isWebGattLive(entry)) {
      return;
    }
    entry.server = undefined;
    entry.chars.clear();
    invalidateStatusFanout(entry.device.id);
    // Our own teardown is not the device going away: swallow one event.
    if (entry.suppressDisconnectFanout) {
      entry.suppressDisconnectFanout = false;
      return;
    }
    // Fan out to any per-device disconnect subscribers (subscribeDisconnect).
    // Iteration over a snapshot guards against a callback unsubscribing itself
    // or a sibling mid-iteration (Set iteration order is insertion order).
    const callbacks = entry.disconnectCallbacks;
    if (callbacks) {
      for (const cb of [...callbacks]) {
        try {
          cb();
        } catch (err) {
          console.warn('Web Bluetooth disconnect subscriber threw:', err);
        }
      }
    }
  });
}

/**
 * Web-Bluetooth arm of `subscribeDisconnect` (Objection 2 — UI side). Appends a
 * per-device callback that the single `gattserverdisconnected` listener
 * installed by `hookDisconnect` fans out to. The listener stays single-shot per
 * device (`entry.disconnectHooked` guard), preserving the regression test at
 * `ble.test.ts:264-277`. Returns a `{remove}` handle that detaches only this
 * subscriber; the underlying listener stays alive for the cached device entry.
 */
function subscribeDisconnectWeb(
  deviceId: string,
  onDisconnect: () => void,
): { remove: () => void } {
  // resolveWebEntry is async, but we cannot await here without changing the
  // synchronous `Subscription` shape callers depend on. Resolve synchronously
  // from the cache; if the device is unknown fall back to the async path so a
  // disconnect subscriber on a freshly rehydrated device still wires up.
  const cached = webDevices.get(deviceId);
  if (cached) {
    return attachWebDisconnect(cached, onDisconnect);
  }
  let removed = false;
  let handle: { remove: () => void } | null = null;
  void resolveWebEntry(deviceId)
    .then((entry) => {
      if (removed) {
        return;
      }
      handle = attachWebDisconnect(entry, onDisconnect);
    })
    .catch((err) => {
      console.warn('subscribeDisconnect: could not resolve Web Bluetooth device:', err);
    });
  return {
    remove: () => {
      removed = true;
      handle?.remove();
    },
  };
}

function attachWebDisconnect(
  entry: WebDeviceEntry,
  onDisconnect: () => void,
): { remove: () => void } {
  if (!entry.disconnectCallbacks) {
    entry.disconnectCallbacks = new Set();
  }
  entry.disconnectCallbacks.add(onDisconnect);
  // Ensure the underlying listener is installed even if `subscribeDisconnect`
  // is called before the first `ensureConnected` (idempotent via the
  // `disconnectHooked` guard, so the regression test that asserts
  // `addEventListener` is called exactly once across a connect/drop/reconnect
  // cycle stays green).
  hookDisconnect(entry);
  return {
    remove: () => {
      entry.disconnectCallbacks?.delete(onDisconnect);
    },
  };
}

/**
 * Resolve a live GATT server, reconnecting if the link has dropped. Re-calling
 * `gatt.connect()` needs no fresh user gesture once the device has been granted
 * through the chooser, and every caller here is already behind one.
 */
async function ensureConnected(entry: WebDeviceEntry): Promise<BluetoothRemoteGATTServer> {
  if (entry.server?.connected === true) {
    return entry.server;
  }
  // De-duplicate concurrent callers: pairing and a Start toggle can both land
  // here with `server` unset and would otherwise each fire `gatt.connect()`,
  // which the peripheral sees as a connect→drop→connect storm.
  if (entry.connecting) {
    return entry.connecting;
  }
  const gatt = entry.device.gatt;
  if (!gatt) {
    throw new Error('Selected device has no GATT server');
  }
  // Anything cached was obtained over the dead link and is now invalid.
  entry.chars.clear();
  // A suppression armed for a teardown whose event never arrived must not
  // swallow the next genuine drop of this new link.
  entry.suppressDisconnectFanout = false;
  hookDisconnect(entry);
  entry.connecting = gatt
    .connect()
    .then((server) => {
      entry.server = server;
      return server;
    })
    .finally(() => {
      entry.connecting = undefined;
    });
  return entry.connecting;
}

function isWebGattLive(entry: WebDeviceEntry): boolean {
  return entry.server?.connected === true || entry.device.gatt?.connected === true;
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

/**
 * Resolve a characteristic on the *current* live link only — never reconnect.
 *
 * Notification subscribers (`subscribeStatusWeb` / `subscribeLogStreamWeb`) must
 * not call `ensureConnected`: when the peripheral deep-sleeps (or otherwise
 * drops GATT), a reconnect-from-subscribe races the teardown and surfaces as
 * `NetworkError: GATT Server is disconnected` on `startNotifications`, and can
 * briefly re-open a link the sleep path just closed (central disconnect 0x0205).
 */
async function getCharacteristicLive(
  entry: WebDeviceEntry,
  service: string,
  characteristic: string,
): Promise<BluetoothRemoteGATTCharacteristic | null> {
  if (!isWebGattLive(entry)) {
    return null;
  }
  const server = entry.server ?? entry.device.gatt;
  if (!server?.connected) {
    return null;
  }
  const key = `${service}:${characteristic}`;
  const cached = entry.chars.get(key);
  if (cached) {
    return cached;
  }
  try {
    const char = await peekChar(server, service, characteristic);
    if (!isWebGattLive(entry)) {
      return null;
    }
    entry.chars.set(key, char);
    return char;
  } catch {
    return null;
  }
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
  // Re-picking an already-known device through the chooser must not drop its
  // live `server` and `disconnectHooked` state — overwriting the entry left the
  // GATT link open with nothing pointing at it and double-hooked the disconnect
  // listener. A handle we don't recognise replaces the old one, link and all.
  const known = webDevices.get(picked.id);
  if (!known) {
    webDevices.set(picked.id, { device: picked, chars: new Map() });
  } else if (known.device !== picked) {
    known.server?.disconnect();
    webDevices.set(picked.id, { device: picked, chars: new Map() });
  }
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
  const entry = await resolveWebEntry(deviceId);
  await ensureConnected(entry);
  return entry.device;
}

/**
 * Tear down the live GATT server and cached characteristics for a web entry.
 * Returns the entry when found so callers can forget or keep the handle.
 */
function releaseWebGatt(deviceId: string): WebDeviceEntry | undefined {
  const entry = webDevices.get(deviceId);
  if (!entry) {
    return undefined;
  }
  if (isWebGattLive(entry)) {
    // Mark before disconnecting: the resulting `gattserverdisconnected` is our
    // own doing, not the device dropping us, so subscribers must not see it.
    entry.suppressDisconnectFanout = true;
  }
  entry.server?.disconnect();
  entry.server = undefined;
  entry.chars.clear();
  // Detach Status CCCD immediately (don't wait for the async
  // `gattserverdisconnected` task) so a fast Disconnect → Connect cannot
  // reuse a fanout whose `ready` already resolved against the dead link.
  invalidateStatusFanout(deviceId);
  return entry;
}

export async function disconnectWeb(deviceId: string): Promise<void> {
  // Tear down the GATT link only. Keep `BluetoothDevice` in `webDevices` so a
  // later Connect can call `gatt.connect()` without another chooser pass.
  releaseWebGatt(deviceId);
}

/**
 * Drop a remembered Web Bluetooth handle (device removed from the app list).
 *
 * Deleting the map entry alone does not forget anything: the origin keeps its
 * permission and `resolveWebEntry` rehydrates the very same device through
 * `getDevices()`. `BluetoothDevice.forget()` revokes the grant; where the
 * browser omits it (Chrome < 101, Safari) the device stays permitted and will
 * reappear, which is the best the platform allows.
 */
export async function forgetWebDevice(deviceId: string): Promise<void> {
  const entry = releaseWebGatt(deviceId);
  if (!entry) {
    return;
  }
  webDevices.delete(deviceId);
  try {
    await entry.device.forget?.();
  } catch (err) {
    console.warn('Web Bluetooth forget() failed:', err);
  }
}

export async function readFirmwareRevisionWeb(deviceId: string): Promise<string> {
  const entry = await resolveWebEntry(deviceId);
  const char = await getCharacteristic(
    entry,
    BLE_UUIDS.DEVICE_INFO_SERVICE,
    BLE_UUIDS.FIRMWARE_REVISION_CHARACTERISTIC,
  );
  const value = await char.readValue();
  return decoder.decode(value);
}

export async function sendCommandWeb(deviceId: string, command: string): Promise<void> {
  const entry = await resolveWebEntry(deviceId);
  const char = await getCharacteristic(
    entry,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.COMMAND_CHARACTERISTIC,
  );
  await char.writeValueWithResponse(encoder.encode(command));
}

/**
 * Heartbeat PING on the live link only — never reconnect.
 *
 * `sendCommandWeb` → `ensureConnected` would re-open GATT after deep sleep and
 * race the peripheral teardown (NetworkError spam + connect/drop storms). The
 * keep-alive must fail closed when the link is already gone so
 * `useDeviceBleSession` can flip the tile to `'sleeping'` and stop polling.
 */
async function writePingWeb(deviceId: string): Promise<void> {
  const entry = await resolveWebEntry(deviceId);
  const char = await getCharacteristicLive(
    entry,
    BLE_UUIDS.BABY_CONTROL_SERVICE,
    BLE_UUIDS.COMMAND_CHARACTERISTIC,
  );
  if (!char) {
    throw new BleLinkDeadError('GATT Server is disconnected');
  }
  try {
    await char.writeValueWithResponse(encoder.encode(BLE_PAYLOAD_TOKENS.PING));
  } catch (err) {
    // A NetworkError here means the link died between the liveness check and
    // the write — same dead-link signal as the `!char` branch above.
    if (err instanceof DOMException && err.name === 'NetworkError') {
      throw new BleLinkDeadError(err.message);
    }
    throw err;
  }
}

// Shared Web Bluetooth notify-subscriber. Resolves the characteristic on the
// *live* link only (never reconnects), starts notifications, decodes each
// `DataView` via `decode`, and returns a handle whose `remove()` reverses the
// subscription. Used by `subscribeLogStreamWeb` (Log Stream char). Status uses
// the refcounted fanout below — multiple Status listeners must share one CCCD.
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
    try {
      const entry = await resolveWebEntry(deviceId);
      if (removed || !isWebGattLive(entry)) {
        return;
      }
      const char = await getCharacteristicLive(entry, service, characteristic);
      if (!char || removed || !isWebGattLive(entry)) {
        return;
      }
      target = char;
      char.addEventListener('characteristicvaluechanged', handler);
      await char.startNotifications();
      // Teardown or peripheral sleep may have landed during the await.
      if (removed || !isWebGattLive(entry)) {
        char.removeEventListener('characteristicvaluechanged', handler);
        char.stopNotifications().catch(() => {});
        target = null;
      }
    } catch (err) {
      if (removed) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      // Expected when the peripheral tears the radio down mid-subscribe
      // (GOING_TO_SLEEP → NimBLE deinit). Do not reconnect; the next explicit
      // connect path owns the link.
      if (/GATT Server is disconnected/i.test(message)) {
        console.warn(`Web Bluetooth ${errorTag} skipped — link already down`);
        return;
      }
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

/**
 * Per-device Status CCCD fanout. `useDeviceBleSession` and `WifiManualForm` both
 * subscribe to Status; a naive per-subscriber `stopNotifications()` would
 * mute NETWORKS:/WIFI_READY: for the other listener (firmware logs showed
 * subscribe→notify→unsubscribe while the UI stayed on "Scanning…").
 *
 * The fanout is keyed by deviceId and MUST be dropped when the GATT link
 * dies (`invalidateStatusFanout`) — Web Bluetooth characteristics are
 * bound to one connection. Reusing a fanout whose `ready` already resolved
 * against a dead char is what broke Wi-Fi scan after unpair → re-pair.
 */
type StatusFanout = {
  callbacks: Set<(payload: string) => void>;
  char: BluetoothRemoteGATTCharacteristic | null;
  handler: ((event: Event) => void) | null;
  ready: Promise<void>;
  resolveReady: () => void;
};

const statusFanouts = new Map<string, StatusFanout>();

function detachStatusFanoutChar(fanout: StatusFanout): void {
  if (fanout.char && fanout.handler) {
    fanout.char.removeEventListener('characteristicvaluechanged', fanout.handler);
    fanout.char.stopNotifications().catch(() => {});
  }
  fanout.char = null;
  fanout.handler = null;
}

/**
 * Drop the shared Status CCCD for `deviceId` so the next subscribe re-arms
 * notifications on a fresh characteristic. Safe to call when no fanout exists.
 */
function invalidateStatusFanout(deviceId: string): void {
  const fanout = statusFanouts.get(deviceId);
  if (!fanout) {
    return;
  }
  statusFanouts.delete(deviceId);
  detachStatusFanoutChar(fanout);
  // Unblock any caller awaiting `ready` on the discarded generation.
  fanout.resolveReady();
}

function getOrCreateStatusFanout(deviceId: string): StatusFanout {
  let fanout = statusFanouts.get(deviceId);
  if (fanout) {
    return fanout;
  }
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  fanout = {
    callbacks: new Set(),
    char: null,
    handler: null,
    ready,
    resolveReady,
  };
  statusFanouts.set(deviceId, fanout);

  void (async () => {
    try {
      const entry = await resolveWebEntry(deviceId);
      // Fanout may have been emptied+deleted while we awaited resolve.
      if (statusFanouts.get(deviceId) !== fanout || !isWebGattLive(entry)) {
        // Do not leave a zombie Map entry (ready resolved, char null) —
        // the next subscribe must create a new fanout and re-arm CCCD.
        if (statusFanouts.get(deviceId) === fanout) {
          statusFanouts.delete(deviceId);
        }
        return;
      }
      const char = await getCharacteristicLive(
        entry,
        BLE_UUIDS.BABY_CONTROL_SERVICE,
        BLE_UUIDS.STATUS_CHARACTERISTIC,
      );
      if (!char || statusFanouts.get(deviceId) !== fanout || !isWebGattLive(entry)) {
        if (statusFanouts.get(deviceId) === fanout) {
          statusFanouts.delete(deviceId);
        }
        return;
      }
      const handler = (event: Event) => {
        const target = event.target as BluetoothRemoteGATTCharacteristic | null;
        if (!target?.value) {
          return;
        }
        const payload = decoder.decode(target.value);
        for (const cb of fanout!.callbacks) {
          cb(payload);
        }
      };
      fanout!.char = char;
      fanout!.handler = handler;
      char.addEventListener('characteristicvaluechanged', handler);
      await char.startNotifications();
      if (statusFanouts.get(deviceId) !== fanout || !isWebGattLive(entry)) {
        char.removeEventListener('characteristicvaluechanged', handler);
        char.stopNotifications().catch(() => {});
        fanout!.char = null;
        fanout!.handler = null;
        if (statusFanouts.get(deviceId) === fanout) {
          statusFanouts.delete(deviceId);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/GATT Server is disconnected/i.test(message)) {
        console.warn('Web Bluetooth Status fanout skipped — link already down');
      } else {
        console.error('Web Bluetooth Status fanout error:', err);
      }
      if (statusFanouts.get(deviceId) === fanout) {
        statusFanouts.delete(deviceId);
      }
    } finally {
      fanout!.resolveReady();
    }
  })();

  return fanout;
}

export function subscribeStatusWeb(
  deviceId: string,
  callback: (payload: string) => void,
): StatusSubscription {
  const fanout = getOrCreateStatusFanout(deviceId);
  fanout.callbacks.add(callback);
  return {
    ready: fanout.ready,
    remove: () => {
      fanout.callbacks.delete(callback);
      if (fanout.callbacks.size > 0) {
        return;
      }
      // Last subscriber — tear down the shared CCCD.
      if (statusFanouts.get(deviceId) === fanout) {
        statusFanouts.delete(deviceId);
      }
      detachStatusFanoutChar(fanout);
    },
  };
}

// Shared helper for the two Log Control opcode writes. The characteristic
// advertises both write classes (gatt-profile.yaml), so prefer the
// write-without-response form the contract pins and fall back to the
// with-response form when the browser omits the optional API or the peripheral
// rejects it — a rejected opcode would otherwise silently never reach the device.
async function writeLogControlWeb(deviceId: string, opcode: number): Promise<void> {
  const entry = await resolveWebEntry(deviceId);
  // Best-effort STOP must not force a reconnect: DevicesList disconnect and the
  // unpair teardown both call stopLogStreaming while the link is already down
  // (or about to be). Reconnecting just to write 0x00 was racing real Connect
  // attempts and showing up as connect→drop→connect storms on the peripheral.
  const live = entry.server?.connected === true || entry.device.gatt?.connected === true;
  if (opcode === BLE_LOG_OPCODES.STOP && !live) {
    return;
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

/** Optional battery query; older firmware silently ignores this opcode. */
export async function queryBatteryStatus(deviceId: string): Promise<void> {
  await sendCommand(deviceId, BLE_COMMANDS.GET_BATTERY);
}
