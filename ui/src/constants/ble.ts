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
   * `PHOTO:<id>` — a photo was captured and durably stored. Split on the
   * first `:` only; the tail is the decimal identifier.
   */
  PHOTO: 'PHOTO',
  /** Capture attempt failed; no identifier exists. */
  PHOTO_FAILED: 'PHOTO_FAILED',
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
 * Health-probe budget for the MANUAL SoftAP join — the fallback path where the
 * automatic join was declined, unsupported or refused a permission, so the user
 * really does have to leave the app and join `baby` from OS settings.
 *
 * On that path the device is reachable ONLY once the user has left the app,
 * opened Android/iOS Wi-Fi settings, and joined the `baby` hotspot — which is
 * exactly what `wifi.hotspotInstructions` tells them to do. Until then every
 * request to `192.168.4.1` fails as `TypeError` (no route), and
 * `isRetryableError` treats that as retryable but it fails INSTANTLY rather than
 * consuming its timeout. With the default budget the whole retry chain therefore
 * collapses to the sum of the back-offs — 500 + 1000 + 2000 ≈ 3.5 s — after
 * which the app latches a reachability error, and `phase === 'softap'` hides the
 * hotspot CTA so there is no retry affordance left in the UI.
 *
 * These give ~55 s of wall clock instead, which is enough to actually switch
 * networks and come back, and still inside the firmware's
 * `SOFTAP_IDLE_TIMEOUT_MS` (160 s). That bound is what matters now, not the BLE
 * heartbeat: after the firmware change the SoftAP owns its own lifetime and
 * survives the BLE central leaving, and each `/health` attempt that lands is
 * itself an HTTP request that resets the AP's idle deadline.
 *
 * STA deliberately keeps the default budget: the device joins the host's own
 * network, so there is no human step to wait for.
 */
export const SOFTAP_HEALTH_TIMEOUTS_MS = [
  5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000,
] as const;

/** Back-off between SoftAP health attempts. Length = TIMEOUTS.length - 1. */
export const SOFTAP_HEALTH_RETRY_DELAYS_MS = [
  5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000,
] as const;

/**
 * Health-probe budget for the PROGRAMMATIC join (`useSoftApJoin`), used once
 * `joinLocalNetwork` has resolved `'joined'`.
 *
 * There is no human in this loop: `onAvailable` already fired, so what is left
 * is the specifier network finishing L3 bring-up (DHCP against the ESP32's
 * DHCP server) and the ESP32 finishing its HTTP bring-up. Until the route is
 * live, each attempt fails INSTANTLY (ConnectException, no timeout consumed) —
 * the same collapse documented on `SOFTAP_HEALTH_TIMEOUTS_MS` above — so the
 * old 4-attempt budget really spanned only its ~10 s of back-off, and a
 * slightly slow lease failed the verify every single time. The failed verify
 * then reverts the whole switch (`fallBackToBle`), which is how "wifi always
 * fails" presented on the bench.
 *
 * Six attempts, plus `SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS` padding instant
 * rejects, give ~44 s of genuine wall clock — still under the manual path's
 * ~55 s and well inside the firmware's `SOFTAP_IDLE_TIMEOUT_MS` (160 s; an
 * associated station defers that deadline anyway).
 *
 * `/health` is still required after a clean `onAvailable`: the process binding
 * proves the ROUTE exists, not that anything is listening on it.
 */
export const SOFTAP_JOINED_HEALTH_TIMEOUTS_MS = [5_000, 5_000, 5_000, 5_000, 5_000, 5_000] as const;

/** Back-off between joined-path health attempts. Length = TIMEOUTS.length - 1. */
export const SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS = [2_000, 3_000, 5_000, 5_000, 5_000] as const;

/**
 * Minimum wall clock per joined-path health attempt (`attemptFloorMs`): pads
 * the instant no-route rejects described above so the budget means time, not
 * attempt count. Applied only on the joined path — the manual path already
 * spans ~55 s through its longer delay table.
 */
export const SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS = 4_000;

/**
 * Budget handed to `ConnectivityManager.requestNetwork`'s timeout overload for
 * one SoftAP join attempt. Sized for a human reading and tapping the system
 * consent dialog, not for radio latency — a previously approved AP skips the
 * dialog entirely and resolves in well under a second.
 */
export const SOFTAP_JOIN_TIMEOUT_MS = 30_000;

/**
 * Bounded retries for a `joinLocalNetwork` outcome of `{ kind: 'unavailable' }`
 * specifically — NOT the other terminal kinds (`permission`, `wifi-off`,
 * `unsupported`, `failed`), which stay terminal and fall straight to `manual`.
 *
 * Android's `requestNetwork` picker matches against Wi-Fi scan results, and the
 * SoftAP is only seconds old when the first request goes out — it is not
 * guaranteed to be in the FIRST scan, and each `requestNetwork` call triggers a
 * fresh one. A first-attempt miss on a just-created AP is therefore the normal
 * case, not a real failure, so it is worth a couple of quick retries before
 * handing the user the manual fallback.
 *
 * `'unavailable'` is ALSO what a declined consent dialog resolves to — the
 * native side cannot tell the two apart — which is why this stays small (2
 * retries, 3 attempts total): the same code path must not turn "the user said
 * no" into a multi-attempt nag.
 */
export const SOFTAP_JOIN_UNAVAILABLE_RETRIES = 2;

/**
 * Delay before each `SOFTAP_JOIN_UNAVAILABLE_RETRIES` retry — long enough for
 * the AP's beacon to land in the NEXT scan a `requestNetwork` retry triggers,
 * short enough that the whole retry budget still reads as a brief pause ahead
 * of the manual fallback rather than a stall.
 */
export const SOFTAP_JOIN_UNAVAILABLE_RETRY_DELAY_MS = 1_200;

/**
 * Client-side capture timeout (feature.md §2). Covers camera + JPEG encode +
 * durable SD write + BLE notify latency. Much shorter than
 * `WIFI_CONNECT_TIMEOUT_MS` — capture has no 60 s association window. Expiry
 * is treated like `PHOTO_FAILED`.
 *
 * BLE-transport path ONLY: on `wifi_ap`, capture goes over HTTP (`POST
 * /capture`, synchronous, id in the response) and does not wait on this timer
 * at all — see `HTTP_CAPTURE_TIMEOUT_MS`.
 */
export const PHOTO_CAPTURE_TIMEOUT_MS = 15_000;

/**
 * Per-attempt timeout for `POST /capture` over the SoftAP HTTP path. The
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
 * Heartbeat target cadence (feature.md §2: 30 s). The app writes `PING` to the
 * Command characteristic on this interval while connected and in the foreground;
 * picked to stay comfortably below the device's 120 s inactivity timeout
 * (`cfg::IDLE_TIMEOUT_MS`), so a single missed tick leaves 60 s of slack.
 */
export const BLE_HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * `useSoftApJoin` polls `GET /status` on this cadence while joined+healthy —
 * ONLY while the app is foregrounded (see the poll lifecycle note in that
 * file). Each poll that lands is itself HTTP activity, which RESETS the
 * firmware's `SOFTAP_IDLE_TIMEOUT_MS` (160 s) deadline; that is intentional
 * while someone is actively looking at the app, and exactly why polling stops
 * the moment the app backgrounds — a poll that never stopped would keep the
 * AP (and its power draw) alive forever, defeating the idle timeout entirely.
 * 20 s is short enough that `current_transport` stays reasonably fresh for
 * the Photos screen, and long enough (8x margin)
 * that it reads as "occasional traffic", not a keep-alive hack.
 */
export const SOFTAP_STATUS_POLL_INTERVAL_MS = 20_000;

/**
 * Single-attempt timeout for each status-poll tick — deliberately short with
 * NO internal retry (`retryDelaysMs: []`): the next tick, `
 * SOFTAP_STATUS_POLL_INTERVAL_MS` later, already acts as a well-spaced retry.
 * A long escalating budget here would let one poll's retries overlap the
 * next tick.
 */
export const SOFTAP_STATUS_POLL_TIMEOUT_MS = 4_000;

/**
 * Consecutive status-poll misses before the app decides the SoftAP is
 * actually gone (not a single blip) and falls back toward BLE — see the
 * "fallback edge" section of `useSoftApJoin`. 2 misses is ~40 s of silence
 * at the interval above, comfortably inside `SOFTAP_IDLE_TIMEOUT_MS` (160 s)
 * so the app notices before the firmware would have given up anyway.
 */
export const SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES = 2;

/**
 * Grace delay before the automatic BLE reconnect nudge that follows a SoftAP
 * fallback. The firmware needs a moment to finish tearing the AP down and
 * restart BLE advertising; attempting `connectToDevice` before it has risks
 * wasting the whole attempt on a device that is not advertising yet.
 */
export const SOFTAP_BLE_RECONNECT_DELAY_MS = 2_000;

/**
 * Single-attempt budget for the best-effort `POST /bluetooth` a SoftAP
 * fallback sends over the STILL-BOUND network before the
 * unbind (the teardown-ordering rule in `useSoftApJoin`'s header). Short and
 * retry-free: a link that answers does so quickly, and a dead one must not
 * stall the fallback the user is already watching.
 */
export const SOFTAP_FALLBACK_TRANSPORT_POST_TIMEOUT_MS = 3_000;

/**
 * BLE reconnect attempts after a Wi-Fi→Bluetooth `POST /bluetooth` was
 * accepted. The firmware advertises BLE beside the kept Wi-Fi link for ≤30 s
 * and drops BLE again if no central subscribes (Wi-Fi untouched — no revert);
 * 3 attempts spaced `SOFTAP_BLE_RECONNECT_DELAY_MS` apart (plus the pair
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
