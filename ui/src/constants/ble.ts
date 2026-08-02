export const BLE_UUIDS = {
  BABY_CONTROL_SERVICE: 'a1b2c3d4-1234-5678-9abc-def012345678',
  COMMAND_CHARACTERISTIC: 'a1b2c3d4-1234-5678-9abc-def012345679',
  STATUS_CHARACTERISTIC: 'a1b2c3d4-1234-5678-9abc-def01234567a',
  LOG_CONTROL_CHARACTERISTIC: 'a1b2c3d4-1234-5678-9abc-def01234567b',
  LOG_STREAM_CHARACTERISTIC: 'a1b2c3d4-1234-5678-9abc-def01234567c',
  DEVICE_INFO_SERVICE: '0000180a-0000-1000-8000-00805f9b34fb',
  FIRMWARE_REVISION_CHARACTERISTIC: '00002a26-0000-1000-8000-00805f9b34fb',
};

// Pinned in feature.md §2 + contracts/ble/gatt-profile.yaml Log Control comment.
// START begins streaming; STOP halts it; 0x02–0xFF are unknown (device logs+ignores).
export const BLE_LOG_OPCODES = { START: 0x01, STOP: 0x00 } as const;

// Max in-app buffered log line length (bytes) — feature.md §2: app MUST support 512 B.
export const BLE_LOG_LINE_MAX = 512;

// MTU floor below which the device REFUSES to start log streaming (feature.md §2
// + gatt-profile.yaml). Mirrors cfg::BLE_MTU_MIN_STREAMING; used only to phrase
// the LOG_REFUSED_MTU error, never to gate the START write — the device decides.
export const BLE_MTU_MIN_STREAMING = 256;

export const BLE_DEVICE_NAME_PREFIX = 'baby';

// SoftAP credentials — must match the firmware's cfg::SOFTAP_SSID / SOFTAP_PASSWORD.
export const SOFTAP_SSID = 'baby';
export const SOFTAP_PASSWORD = 'babypassword';

export const BLE_COMMANDS = {
  SCAN_WIFI: 'SCAN_WIFI',
  /**
   * `CONNECT:<ssid>:<password>` — the device splits on the FIRST `:` only
   * (gatt-profile.yaml lines 43-49), so the password MAY contain `:` and the
   * writer does NOT escape it. SSIDs may not contain `:`.
   */
  CONNECT: (ssid: string, password: string) => `CONNECT:${ssid}:${password}`,
  START_AP: 'START_AP',
  HOTSPOT: (ssid: string, password: string) => `HOTSPOT:${ssid},${password}`,
  TRANSFER_COMPLETE: 'TRANSFER_COMPLETE',
  // Manual sleep request — feature.md §2: device emits GOING_TO_SLEEP then deep-sleeps.
  SLEEP: 'SLEEP',
  /** Non-mutating transport query → `TRANSPORT:<kind>` notify (v2). */
  STATUS: 'STATUS',
  /** Read NVS provisioning_strategy → `PREF:<value>` (v2). */
  GET_PREF: 'GET_PREF',
  /** Write provisioning_strategy → `PREF:<value>` echo (v2). */
  SET_PREF: (value: string) => `SET_PREF:${value}`,
  /**
   * Bare capture opcode — no argument. A trailing argument is malformed and
   * silently ignored by the device (feature.md §2).
   */
  CAPTURE: 'CAPTURE',
};

export const BLE_PAYLOAD_TOKENS = {
  LINK_READY: 'LINK_READY',
  PING: 'PING',
  PONG: 'PONG',
  /**
   * `LOG_REFUSED_MTU:<negotiated>` — the device refused a START opcode because
   * the negotiated MTU is below the 256-byte streaming floor. Log Control is
   * write-without-response-class and cannot NACK, so this Status notification
   * is the only signal that the stream never started.
   */
  LOG_REFUSED_MTU: 'LOG_REFUSED_MTU',
  /**
   * Pre-sleep notice — feature.md §2: emitted exactly once immediately before
   * the device tears down the BLE radio and enters deep sleep. The app MUST
   * treat reception as authoritative end-of-session (replacing an abrupt
   * disconnect) and transition to `btState: 'sleeping'`.
   */
  GOING_TO_SLEEP: 'GOING_TO_SLEEP',
  /**
   * `NETWORKS:<csv>` — one-shot Wi-Fi scan result. The body is a single
   * comma-joined SSID list, TRUNCATED to fit one notification; the app MUST
   * tolerate a truncated tail and treats an empty tail as zero networks
   * (gatt-profile.yaml lines 77-92).
   */
  NETWORKS: 'NETWORKS',
  /**
   * `WIFI_READY:<ip>` — success-path second notify (after `CONNECTED:<mode>`).
   * The app slices on the first `:` only so an IPv6 lease (multiple `:`)
   * survives intact.
   */
  WIFI_READY: 'WIFI_READY',
  /** Single-notify failure token (gatt-profile.yaml lines 94-99). */
  WIFI_FAILED: 'WIFI_FAILED',
  /**
   * `CONNECTED:<mode>` — success-path first notify (mode = STA | AP). The
   * argument is forwarded to `linkProven` and discarded; the IP arrives on the
   * follow-up `WIFI_READY:` notify.
   */
  CONNECTED: 'CONNECTED',
  /**
   * `TRANSPORT:<kind>` — reply to STATUS (v2). kind ∈ wifi_sta | wifi_ap |
   * wifi_hotspot | idle. Distinct from reactive CONNECTED:<mode>.
   */
  TRANSPORT: 'TRANSPORT',
  /**
   * `PREF:<value>` — reply to GET_PREF / echo for SET_PREF (v2).
   * value ∈ rejoin_first | scan_first.
   */
  PREF: 'PREF',
  /**
   * `PHOTO:<id>` — a photo was captured and durably stored. Split on the
   * first `:` only; the tail is the decimal identifier.
   */
  PHOTO: 'PHOTO',
  /** Capture attempt failed; no identifier exists. */
  PHOTO_FAILED: 'PHOTO_FAILED',
} as const;

/**
 * Client-side Wi-Fi connect timeout. Must exceed the firmware's
 * `cfg::WIFI_CONNECT_TIMEOUT_MS` (60 s — Arduino-ESP32
 * `waitForConnectResult` default) plus BLE notify slack; a `setTimeout` on
 * this value is treated as failure if no `WIFI_READY:` / `WIFI_FAILED`
 * arrives. See `WifiSetup.tsx`.
 */
export const WIFI_CONNECT_TIMEOUT_MS = 70_000;

/**
 * Client-side capture timeout (feature.md §2). Covers camera + JPEG encode +
 * durable SD write + BLE notify latency. Much shorter than
 * `WIFI_CONNECT_TIMEOUT_MS` — capture has no 60 s association window. Expiry
 * is treated like `PHOTO_FAILED`.
 */
export const PHOTO_CAPTURE_TIMEOUT_MS = 15_000;

/**
 * Heartbeat target cadence (feature.md §2: 30 s). The app writes `PING` to the
 * Command characteristic on this interval while connected and in the foreground;
 * picked to stay comfortably below the device's 120 s inactivity timeout
 * (`cfg::IDLE_TIMEOUT_MS`), so a single missed tick leaves 60 s of slack.
 */
export const BLE_HEARTBEAT_INTERVAL_MS = 30_000;

export const BLE_FIRMWARE_REVISION_E2E = 'baby-fw-1.0.0';
