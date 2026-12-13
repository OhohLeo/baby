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
export const BLE_COMMANDS = {
  SCAN_WIFI: 'SCAN_WIFI',
  /**
   * `CONNECT:<ssid>:<password>` — the device splits on the FIRST `:` only
   * (gatt-profile.yaml, CONNECT: parsing rules), so the password MAY contain `:` and the
   * writer does NOT escape it. SSIDs may not contain `:`.
   */
  CONNECT: (ssid: string, password: string) => `CONNECT:${ssid}:${password}`,
  HOTSPOT: (ssid: string, password: string) => `HOTSPOT:${ssid},${password}`,
  TRANSFER_COMPLETE: 'TRANSFER_COMPLETE',
  // Manual sleep request — feature.md §2: device emits GOING_TO_SLEEP then deep-sleeps.
  SLEEP: 'SLEEP',
  /** Non-mutating transport query → `TRANSPORT:<kind>` notify (v2). */
  STATUS: 'STATUS',
  /**
   * Bare capture opcode — no argument. A trailing argument is malformed and
   * silently ignored by the device (feature.md §2).
   */
  CAPTURE: 'CAPTURE',
  /**
   * `SWITCH:<kind>` — request the device designate <kind> (ble | wifi) as the
   * active control channel (gatt-profile.yaml Command block). Ack sequence:
   * `SWITCHING:<kind>` then `TRANSPORT:<kind>` on success, or
   * `SWITCH_FAILED:<kind>` (device reverts) on failure. `SWITCH:wifi` is
   * always refused since the no-connection-memory change (the device stores no
   * credentials); reaching Wi-Fi is a provisioning run, not a switch.
   */
  SWITCH: (kind: 'ble' | 'wifi') => `SWITCH:${kind}`,
  /** Bare read opcode — no argument. Answered by one `CAM:<csv>` notify. */
  GET_CAM: 'GET_CAM',
  GET_BATTERY: 'GET_BATTERY',
  /**
   * `SET_CAM:<key>=<value>` — change ONE camera setting (gatt-profile.yaml
   * Command block). The device parses on the FIRST `:` then the FIRST `=`, so
   * one key per write; changing several settings means several writes, which
   * is what keeps the payload inside the smallest negotiated MTU without a
   * continuation protocol.
   *
   * Accepted → one `CAM:<csv>` notify carrying the settings now in force.
   * REJECTED → nothing at all: an unknown key or an out-of-vocabulary value is
   * silently ignored and the settings are left unchanged. Absence of the notify
   * IS the rejection signal, so a caller that needs certainty follows up with
   * `GET_CAM` rather than waiting for an error that never comes.
   */
  SET_CAM: (key: string, value: string | number) => `SET_CAM:${key}=${value}`,
  /** Bare, non-mutating read opcode — no argument. Answered by one `CLOCK:<csv>` notify. */
  GET_CLOCK: 'GET_CLOCK',
  /**
   * `SET_CLOCK:<utc>,<utc_offset>` — hand the device the phone's clock
   * (gatt-profile.yaml Command block): UTC whole seconds since the epoch, then
   * minutes EAST of UTC. The device parses on the FIRST `:` then the FIRST `,`
   * and adopts both unconditionally. Values come from `currentClockPayload()`
   * (`@/utils/clock`), which already holds them to the contract's ranges.
   *
   * Accepted → one `CLOCK:<csv>` notify with the state now in force. REJECTED
   * (missing, non-numeric or out-of-range field) → silence, clock unchanged,
   * exactly like `SET_CAM:`. Written on every BLE connection, fire-and-forget:
   * nothing waits for the echo.
   */
  SET_CLOCK: (utc: number, utcOffset: number) => `SET_CLOCK:${utc},${utcOffset}`,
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
   * (gatt-profile.yaml, NETWORKS:<csv> rules).
   */
  NETWORKS: 'NETWORKS',
  /**
   * `WIFI_READY:<ip>` — success-path second notify (after `CONNECTED:<mode>`).
   * The app slices on the first `:` only so an IPv6 lease (multiple `:`)
   * survives intact.
   */
  WIFI_READY: 'WIFI_READY',
  /** Single-notify failure token (gatt-profile.yaml, success double-notify rule). */
  WIFI_FAILED: 'WIFI_FAILED',
  /**
   * `CONNECTED:<mode>` — success-path first notify (mode = STA | AP). The
   * argument is forwarded to `linkProven` and discarded; the IP arrives on the
   * follow-up `WIFI_READY:` notify.
   */
  CONNECTED: 'CONNECTED',
  /**
   * `TRANSPORT:<kind>` — reply to STATUS (v2). kind ∈ wifi_sta |
   * wifi_hotspot | idle. Distinct from reactive CONNECTED:<mode>.
   */
  TRANSPORT: 'TRANSPORT',
  /**
   * `PHOTO:<id>` — a photo was captured and durably stored. Split on the
   * first `:` only; the tail is the decimal identifier.
   */
  PHOTO: 'PHOTO',
  /** Capture attempt failed; no identifier exists. */
  PHOTO_FAILED: 'PHOTO_FAILED',
  /**
   * `CAM:<csv>` — the camera settings now in force, as comma-separated
   * `key=value` pairs. Emitted in reply to `GET_CAM` and to an ACCEPTED
   * `SET_CAM:`; a rejected write emits nothing.
   *
   * Parsed by `@/utils/camera-settings`. Order is not guaranteed and unknown
   * keys must be ignored, so the device can add read-only facts (it already
   * sends `sensor`, `resolution`, `jpeg_quality`) without breaking the app.
   */
  CAM: 'CAM',
  BATTERY: 'BATTERY',
  /**
   * `CLOCK:<csv>` — the device clock state, mirroring the HTTP `ClockState`
   * key for key: `set=1,utc=<s>,utc_offset=<min>` or `set=0` (time unknown,
   * the numbers omitted). Reply to `GET_CLOCK` and to an ACCEPTED
   * `SET_CLOCK:`. Same csv grammar as `CAM:`; parsed by `@/utils/clock`.
   */
  CLOCK: 'CLOCK',
  /**
   * `SWITCHING:<kind>` — switch request accepted, new link being established
   * (exclusive-energy-modes). Maps to `connectionSwitch: {target, 'switching'}`
   * and drives the blinking transport glyph.
   */
  SWITCHING: 'SWITCHING',
  /**
   * `SWITCH_FAILED:<kind>` — switch failed; the device reverted to the prior
   * active transport (re-emits `TRANSPORT:<old_kind>`). Maps to
   * `connectionSwitch: {target, 'failed'}` — surfaced, never silent.
   */
  SWITCH_FAILED: 'SWITCH_FAILED',
} as const;

/**
 * Client-side Wi-Fi connect timeout. Must exceed the firmware's
 * `cfg::WIFI_CONNECT_TIMEOUT_MS` (60 s — Arduino-ESP32
 * `waitForConnectResult` default) plus BLE notify slack; a `setTimeout` on
 * this value is treated as failure if no `WIFI_READY:` / `WIFI_FAILED`
 * arrives. See `WifiManualForm.tsx`.
 */
export const WIFI_CONNECT_TIMEOUT_MS = 70_000;

/**
 * How long the manual Wi-Fi form waits for a `NETWORKS:` reply after writing
 * `SCAN_WIFI` before it assumes the notify was lost and re-sends. The device's
 * scan settles in ~4 s, and the `NETWORKS:` notify fires inside the coex
 * -degraded window right after `SCAN_DONE` — where a single notify is "often
 * dropped; app never sees it" (firmware `finishScanNotify`), which the
 * firmware already retransmits 3× to mitigate. When even that burst is lost
 * the write was fire-and-forget with no re-arm, so the form hung on
 * "Looking for networks" forever. 8 s clears a healthy scan with margin.
 */
export const WIFI_SCAN_RESPONSE_TIMEOUT_MS = 8_000;

/**
 * Total `SCAN_WIFI` writes (initial + retries) before the form gives up and
 * shows its failure surface with the manual Rescan button. Independent of
 * `WIFI_AUTO_RESCAN_MAX`, which counts association (`WIFI_FAILED`) retries.
 */
export const WIFI_SCAN_MAX_ATTEMPTS = 3;

/**
 * Client-side capture timeout (feature.md §2). Covers camera + JPEG encode +
 * durable SD write + BLE notify latency. Much shorter than
 * `WIFI_CONNECT_TIMEOUT_MS` — capture has no 60 s association window. Expiry
 * is treated like `PHOTO_FAILED`.
 *
 * BLE-transport path ONLY: on Wi-Fi, capture goes over HTTP (`POST
 * /capture`, synchronous, id in the response) and does not wait on this timer
 * at all — see `HTTP_CAPTURE_TIMEOUT_MS`.
 */
export const PHOTO_CAPTURE_TIMEOUT_MS = 15_000;

/**
 * Per-attempt timeout for `POST /capture` over the Wi-Fi HTTP path. The
 * firmware capture is synchronous — the response is held until the photo is
 * committed to storage, measured ~400 ms — so this budgets a few seconds of
 * slack for camera/JPEG/SD variance, not for a long-running job.
 */
export const HTTP_CAPTURE_TIMEOUT_MS = 8_000;

/**
 * Retries for `POST /capture` — transport/timeout failures only; 409/503 are
 * real answers `postCapture` returns rather than throws, so they never reach
 * this budget (see `postCapture`'s doc comment). One retry covers a transient
 * Wi-Fi hiccup without letting the capture spinner drag out far past the
 * ~400 ms the device actually takes.
 */
export const HTTP_CAPTURE_RETRY_DELAYS_MS = [1_000] as const;

/**
 * Single-attempt budget for `POST /clock` on each Wi-Fi connection. Setting
 * the clock is background work with no retry (the next connection sets it
 * again), so it is kept short: it never holds the device lane, and a capture
 * queued behind it waits at most one such round trip.
 */
export const CLOCK_SET_TIMEOUT_MS = 3_000;

/**
 * Heartbeat target cadence (feature.md §2: 30 s). The app writes `PING` to the
 * Command characteristic on this interval while connected and in the foreground;
 * picked to stay comfortably below the device's 120 s inactivity timeout
 * (`cfg::IDLE_TIMEOUT_MS`), so a single missed tick leaves 60 s of slack.
 */
export const BLE_HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Grace delay before the automatic BLE reconnect nudge that follows a Wi-Fi
 * fallback. The firmware needs a moment to finish tearing the link down and
 * restart BLE advertising; attempting `connectToDevice` before it has risks
 * wasting the whole attempt on a device that is not advertising yet.
 */
export const WIFI_TO_BLE_RECONNECT_DELAY_MS = 2_000;

/**
 * BLE reconnect attempts after a Wi-Fi→Bluetooth `POST /bluetooth` was
 * accepted. The firmware advertises BLE beside the kept Wi-Fi link for ≤30 s
 * and drops BLE again if no central subscribes (Wi-Fi untouched — no revert);
 * 3 attempts spaced `WIFI_TO_BLE_RECONNECT_DELAY_MS` apart (plus the pair
 * attempts' own duration) stay inside that window.
 */
export const ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS = 3;

/**
 * Single-attempt budget for the U8 boot-reconciliation probe: BLE
 * discovery/connect failed for a Bluetooth-mode device, so ask `http://baby.local/status`
 * ONCE whether the device woke into Wi-Fi mode via boot rejoin. Deliberately short
 * and retry-free — a genuinely sleeping device must not stall the connect
 * failure path.
 */
export const BOOT_STATUS_PROBE_TIMEOUT_MS = 3_000;

export const BLE_FIRMWARE_REVISION_E2E = 'baby-fw-1.0.0';
