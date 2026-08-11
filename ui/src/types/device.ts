export type Transport = 'bluetooth' | 'wifi';

/**
 * Device-side active control channel (mirrors BLE TRANSPORT:<kind> / HTTP
 * current_transport). `'ble'` is reported whenever BLE is the live channel —
 * after a SWITCH:ble completes, and on the device's first-activity
 * Idle → BleActive promotion — so it is NOT interchangeable with `'idle'`.
 */
export type DeviceTransport = 'wifi_sta' | 'wifi_ap' | 'wifi_hotspot' | 'ble' | 'idle';

export type ProvisioningStrategy = 'rejoin_first' | 'scan_first';

export type ConnectionPhase = 'idle' | 'detecting' | 'wifi' | 'done' | 'error';

/** In-app SoftAP join progress — see `Device.apJoinState`. */
export type ApJoinState = 'joining' | 'joined' | 'rejoining' | 'manual' | 'unsupported';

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
   * Used to gate WifiSetup on Settings (show only when `'idle'`).
   */
  currentTransport?: DeviceTransport;
  /** NVS-backed boot provisioning policy (from PREF: / HTTP). */
  provisioningStrategy?: ProvisioningStrategy;
  /**
   * Progress of the in-app SoftAP join (`useSoftApJoin`), independent of the
   * device-side `currentTransport`.
   * - `'joining'` / `'rejoining'` — a `requestNetwork` is in flight. `'rejoining'`
   *   is transient recovery after the bound network was lost (backgrounding), and
   *   must NOT be presented as a broken device.
   * - `'joined'` — this process is bound to the AP; HTTP to 192.168.4.1 works.
   * - `'manual'` — automatic join declined/failed/out of retries; the credentials
   *   card + `wifi.hotspotInstructions` are the path forward.
   * - `'unsupported'` — iOS/web, or Android below API 29. Same UI as `'manual'`.
   */
  apJoinState?: ApJoinState;
  mac?: string;
  /** Legacy numeric RSSI from BLE scan; prefer btRssi for display. */
  rssi?: number;
  btRssi?: string;
  ip?: string;
  /**
   * True while an HTTP call to this device is in a post-timeout retry.
   * Drives the green loading spinner beside the Wi-Fi glyph.
   */
  httpRetrying?: boolean;
}

export interface LinkState {
  deviceId: string | null;
  phase: ConnectionPhase;
  error?: string;
}

export interface DeviceStatus {
  mode: 'STA' | 'AP' | 'HOTSPOT' | 'IDLE';
  current_transport: DeviceTransport | 'ethernet_reserved';
  provisioning_strategy: ProvisioningStrategy;
  ip?: string;
  ssid?: string;
  rssi?: number;
  storage_free: number;
}

export interface DevicePrefs {
  provisioning_strategy: ProvisioningStrategy;
}

export interface UploadResult {
  filename: string;
  size: number;
}
