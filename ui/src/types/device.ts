import type { ClockState } from '@/utils/clock';

export type Transport = 'bluetooth' | 'wifi';

/**
 * Device-side active control channel (mirrors BLE TRANSPORT:<kind> / HTTP
 * current_transport). `'ble'` is reported whenever BLE is the live channel —
 * after a SWITCH:ble completes, and on the device's first-activity
 * Idle → BleActive promotion — so it is NOT interchangeable with `'idle'`.
 */
export type DeviceTransport = 'wifi_sta' | 'wifi_hotspot' | 'ble' | 'idle';

/**
 * Exclusive connection modes. App-side labels over the wire `TRANSPORT:<kind>` /
 * `current_transport` reporting — no new wire concept.
 * - `'off'` — no link at all: the device is asked to enter deep sleep, over
 *   whichever radio is currently live (BLE `SLEEP`, or `POST /sleep`). Terminal
 *   for the session — the device is woken by its own wake source, and the app
 *   reconnects from the devices sheet, not from this picker.
 * - `'bluetooth'` — BLE-only: capture + status notifications; no photo preview.
 * - `'wifi_hotspot'` — THIS PHONE creates a local-only network (`wifi_hotspot`)
 *   and the device joins it. HTTP-only, capture + preview. The phone keeps its
 *   mobile data — it is the one hosting. Needs `startLocalOnlyHotspot`, so it
 *   does not exist on web/iOS (see `isHotspotSupported`).
 * - `'wifi_network'` — the device joins the HOUSEHOLD Wi-Fi (`wifi_sta`) and is
 *   reachable normally. HTTP-only, capture + preview. Available everywhere.
 *
 * NOT REACHABLE FROM ONE ANOTHER: both Wi-Fi modes are entered by a BLE write,
 * and the exclusivity invariant means BLE is torn down while either is active.
 * Going between them necessarily passes through `'bluetooth'` — which is why
 * `ConnectionModePicker` HIDES the other Wi-Fi option rather than offering a
 * control that could never work.
 *
 * Distinct from {@link Transport}, which shares the `'bluetooth'` spelling but
 * means *how the device was added* — see `DevicesList.handleSelect`.
 */
export type ConnectionMode = 'off' | 'bluetooth' | 'wifi_hotspot' | 'wifi_network';

/**
 * Which leg of a switch is running. The modal renders one row per step, so
 * these are user-visible stages, not internal bookkeeping.
 * - `'requesting'` — the command is being written (`SWITCH:wifi` / `START_AP` /
 *   `CONNECT:` over BLE, or `POST /bluetooth`).
 * - `'bringUp'` — the device is raising its radio: awaiting `WIFI_READY:<ip>`,
 *   or re-advertising after accepting a switch back to BLE.
 * - `'verifying'` — proving the new link: `GET /health` + `/status`, the STA
 *   confirm, or the bounded BLE reconnect.
 * - `'scanning'` / `'selecting'` — the manual fallback only: `SCAN_WIFI` in
 *   flight, then waiting for the user to pick a network and type a password.
 */
export type ConnectionSwitchStep =
  'requesting' | 'bringUp' | 'verifying' | 'scanning' | 'selecting';

/**
 * In-flight or failed connection-mode switch. Cleared (set `undefined`) once the
 * target mode is confirmed. Its presence is what opens the connection modal,
 * and `step` is what the modal's progress list reads; `state: 'failed'` turns
 * that list into the failure surface — a failed switch is never silent. Also
 * doubles as the `expectingBleTeardown` flag: while the target is either Wi-Fi
 * mode and `state: 'switching'`, the BLE central drop is EXPECTED.
 */
export type ConnectionSwitch = {
  target: ConnectionMode;
  state: 'switching' | 'failed';
  step: ConnectionSwitchStep;
  /**
   * Why raising the phone's hotspot was refused, when that is what failed.
   * Each value has its own remedy — grant the permission, turn Wi-Fi on, turn
   * your own tethering off — so the modal names the one that applies instead
   * of a generic "could not switch".
   */
  reason?: 'permission' | 'wifi-off' | 'tethering-active';
};

/**
 * BLE link / Wi-Fi association state machine values.
 * - `'sleeping'` is terminal for the BLE session (set on `GOING_TO_SLEEP`).
 * - Wi-Fi: `'connected'` = device reported `WIFI_READY` (green glyph);
 *   `'error'` = associated but host HTTP failing (red glyph).
 */
export type ConnectionState = 'connected' | 'disconnected' | 'connecting' | 'error' | 'sleeping';

export interface Device {
  id: string;
  name: string;
  short: string;
  type: string;
  icon: string;
  transport: Transport;
  connected: boolean;
  btState: ConnectionState;
  wifiState: ConnectionState;
  /** BLE pairing state — drives BT-green/Wi-Fi-present iconography + LogsSection visibility. */
  paired: boolean;
  /**
   * Device-side radio transport from `TRANSPORT:<kind>` / HTTP `current_transport`.
   * Distinguishes the Wi-Fi shapes (`wifi_hotspot` is the phone-hosted network)
   * for the connection-details section.
   */
  currentTransport?: DeviceTransport;
  /**
   * Exclusive connection mode. Always populated by `normalizeDevice` (defaults:
   * Wi-Fi-added devices are `'wifi_network'` from the start — and can never go
   * `'bluetooth'`, they have no BLE identity — BLE-added devices start
   * `'bluetooth'`). Legacy `'low'`/`'high'` records are remapped on load; see
   * `connectionModeOf`.
   */
  connectionMode?: ConnectionMode;
  /** In-flight/failed mode switch — see {@link ConnectionSwitch}. Per-session. */
  connectionSwitch?: ConnectionSwitch;
  mac?: string;
  /** Legacy numeric RSSI from BLE scan; prefer btRssi for display. */
  rssi?: number;
  btRssi?: string;
  ip?: string;
  /**
   * Network the device is associated with, for the connection-details section.
   * Known only when the app itself put it there (the manual Wi-Fi form) or read
   * it back from `GET /status`; a device adopted on boot may have none, and the
   * row is omitted rather than guessed.
   */
  ssid?: string;
  /**
   * True while an HTTP call to this device is in a post-timeout retry.
   * Drives the green loading spinner beside the Wi-Fi glyph.
   */
  httpRetrying?: boolean;
  /**
   * What the device last said about its clock: the echo of the set the app
   * sends on every connection (`CLOCK:<csv>` over BLE, the `POST /clock` body
   * over Wi-Fi). Per-session and read-only; `undefined` until the device
   * answers, and stays so against firmware without a clock, which hides the
   * row rather than claiming anything.
   */
  clock?: ClockState;
}

/**
 * A patch for `updateDevice`. The FUNCTIONAL form exists for updates that must
 * not clobber concurrent state — notably switch-progress writes, which race
 * against the device's own `SWITCH_FAILED:` notify and must never revive a
 * switch it has already failed.
 */
export type DevicePatch = Partial<Device> | ((current: Device) => Partial<Device>);

export interface DeviceStatus {
  mode: 'STA' | 'AP' | 'HOTSPOT' | 'IDLE';
  current_transport: DeviceTransport | 'ethernet_reserved';
  ip?: string;
  ssid?: string;
  rssi?: number;
  storage_free: number;
}

export interface UploadResult {
  filename: string;
  size: number;
}
