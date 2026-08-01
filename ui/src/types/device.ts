export type Transport = 'bluetooth' | 'wifi';

/** Device-side network transport (mirrors BLE TRANSPORT:<kind> / HTTP current_transport). */
export type DeviceTransport = 'wifi_sta' | 'wifi_ap' | 'wifi_hotspot' | 'idle';

export type ProvisioningStrategy = 'rejoin_first' | 'scan_first';

export type ConnectionPhase = 'idle' | 'detecting' | 'wifi' | 'done' | 'error';

/**
 * BLE link state machine values.
 * - `'sleeping'` is terminal for the session (set on `GOING_TO_SLEEP`): the app
 *   does not auto-reconnect, and a relaunch resets to `'disconnected'` via
 *   `useDevices` (feature.md §2).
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
  mac?: string;
  /** Legacy numeric RSSI from BLE scan; prefer btRssi for display. */
  rssi?: number;
  btRssi?: string;
  ip?: string;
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
