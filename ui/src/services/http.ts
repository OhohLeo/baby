import { DeviceStatus, UploadResult } from '@/types/device';
import { z } from 'zod';
import { fetchWithTimeout, withHttpRetries, type HttpRequestOptions } from '@/services/http-retry';

export {
  HTTP_TIMEOUT_MS,
  HTTP_TIMEOUTS_MS,
  HTTP_RETRY_DELAYS_MS,
  HttpTimeoutError,
  withHttpRetries,
  type HttpRequestOptions,
} from '@/services/http-retry';

// Runtime gate on `GET /status`. MUST stay in sync with the `DeviceTransport`
// union in `@/types/device` — this is a separate validator, and an unlisted
// kind makes `DeviceStatusSchema.parse()` throw, which fails the whole
// `fetchStatus` call rather than degrading. `ble` is emitted whenever BLE is
// the active control channel (SWITCH:ble, or the device's first-activity
// Idle → BleActive promotion).
const DeviceTransportSchema = z.enum([
  'wifi_sta',
  'wifi_ap',
  'wifi_hotspot',
  'ble',
  'idle',
  'ethernet_reserved',
]);

// zod strips unknown keys, so a firmware reporting fields this app does not
// model (older builds still emitted `provisioning_strategy` here) parses fine
// — exactly the tolerance we want across firmware versions.
const DeviceStatusSchema = z.object({
  mode: z.enum(['STA', 'AP', 'HOTSPOT', 'IDLE']),
  current_transport: DeviceTransportSchema,
  ip: z.string().optional(),
  ssid: z.string().optional(),
  rssi: z.number().optional(),
  storage_free: z.number(),
});

const UploadResultSchema = z.object({
  filename: z.string(),
  size: z.number(),
});

const CaptureSuccessSchema = z.object({ id: z.number() });

const TransportSwitchResultSchema = z.object({
  transport: z.literal('ble'),
  state: z.enum(['switching', 'active']),
});

const HttpErrorSchema = z.object({ error: z.string() });

/** `POST /sleep` 200 body — parity for the BLE `GOING_TO_SLEEP` Status token. */
const SleepResultSchema = z.object({ status: z.literal('sleeping') });

/**
 * Outcome of `POST /bluetooth` (exclusive-energy-modes). Like `postCapture`,
 * the documented non-2xx answers are RETURNED, not thrown — `withHttpRetries`
 * only retries thrown (timeout/network) errors, so a 409
 * `SWITCH_IN_PROGRESS` / `CAPTURE_IN_PROGRESS` is never blind-retried.
 * - `'switching'` — accepted; the connection close that follows is the
 *   documented EXPECTED teardown (the body settles this call before the
 *   close, so no special casing is needed here).
 * - `'active'` — no-op: BLE is already the active transport.
 * - `'rejected'` — 400 (unknown transport) or 409 (busy/lock); `error` carries
 *   the contract string (`SWITCH_IN_PROGRESS` / `CAPTURE_IN_PROGRESS` /
 *   `UPLOAD_IN_PROGRESS` / `UNKNOWN_TRANSPORT` fallback).
 * - `'failed'` — 503; the device reverted to the prior active transport.
 */
export type TransportSwitchOutcome =
  | { kind: 'switching'; transport: 'ble' }
  | { kind: 'active'; transport: 'ble' }
  | { kind: 'rejected'; error: string }
  | { kind: 'failed' };

/**
 * Outcome of `POST /capture` over the SoftAP HTTP path. `'captured'` carries
 * the id straight from the response — there is no `PHOTO:<id>` BLE token on
 * this path, since BLE may be fully torn down while on `wifi_ap`.
 */
export type CaptureOutcome =
  { kind: 'captured'; id: number } | { kind: 'in_progress' } | { kind: 'failed' };

// Bracket access avoids Expo babel rewriting `process.env.EXPO_*` into
// `expo/virtual/env` (which Jest cannot parse).
const API_BASE = process.env['EXPO_PUBLIC_API_URL'] ?? 'http://baby.local';

export async function fetchStatus(
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<DeviceStatus> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(`${baseUrl}/status`, undefined, timeoutMs);
    if (!response.ok) {
      throw new Error('Failed to fetch device status');
    }
    const data = await response.json();
    return DeviceStatusSchema.parse(data);
  }, options);
}

export async function fetchHealth(
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<boolean> {
  try {
    return await withHttpRetries(async (timeoutMs) => {
      const response = await fetchWithTimeout(`${baseUrl}/health`, undefined, timeoutMs);
      if (!response.ok) {
        return false;
      }
      const data = await response.json();
      return data.status === 'ok';
    }, options);
  } catch (error) {
    // Exhausted retries (timeout / network) or unexpected throw. The cause is
    // deliberately kept visible: release builds retain console.warn, so a
    // policy-level rejection (e.g. Android cleartext) shows up in logcat
    // instead of dying as a bare "not reachable".
    console.warn(`[http] health check failed for ${baseUrl}:`, error);
    return false;
  }
}

/**
 * `POST /capture` — synchronous on the device: the response is not sent until
 * the photo is committed to storage (measured ~400 ms). 409/503 are real,
 * current answers, not transport failures, so they are RETURNED, not thrown —
 * `withHttpRetries` only retries a thrown (timeout/network) error, which means
 * a `409 CAPTURE_IN_PROGRESS` is never blind-retried into hammering a capture
 * that is already running.
 */
export async function postCapture(
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<CaptureOutcome> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(`${baseUrl}/capture`, { method: 'POST' }, timeoutMs);
    if (response.status === 409) {
      return { kind: 'in_progress' };
    }
    if (response.status === 503) {
      return { kind: 'failed' };
    }
    if (!response.ok) {
      // Out of contract — a genuine fault, not one of the documented outcomes.
      throw new Error(`Unexpected /capture response: ${response.status}`);
    }
    const data = await response.json();
    const { id } = CaptureSuccessSchema.parse(data);
    return { kind: 'captured', id };
  }, options);
}

/**
 * `POST /bluetooth` — HTTP parity for the BLE `SWITCH:ble` opcode, the
 * Bluetooth counterpart of the `/wifi/*` routes. See
 * {@link TransportSwitchOutcome} for the returned-not-thrown mapping of the
 * documented 200/409/503 answers.
 *
 * DELIBERATELY BODILESS — no `Content-Type`, no JSON. On web that makes the
 * request CORS-simple, so the browser sends it straight to the device instead
 * of preflighting with `OPTIONS` first. The former `/transport` JSON request
 * was preflighted, the firmware answered the preflight 404, and the switch
 * back to Bluetooth never left the browser. Do not add headers here.
 */
export async function postBluetooth(
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<TransportSwitchOutcome> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(`${baseUrl}/bluetooth`, { method: 'POST' }, timeoutMs);
    if (response.status === 400 || response.status === 409) {
      const parsed = HttpErrorSchema.safeParse(await response.json().catch(() => null));
      return {
        kind: 'rejected',
        error: parsed.success ? parsed.data.error : 'UNKNOWN_TRANSPORT',
      };
    }
    if (response.status === 503) {
      return { kind: 'failed' };
    }
    if (!response.ok) {
      // Out of contract — a genuine fault, not one of the documented outcomes.
      throw new Error(`Unexpected /bluetooth response: ${response.status}`);
    }
    const data = await response.json();
    const { transport, state } = TransportSwitchResultSchema.parse(data);
    return state === 'active' ? { kind: 'active', transport } : { kind: 'switching', transport };
  }, options);
}

/**
 * `POST /sleep` — HTTP parity for the BLE `SLEEP` opcode
 * (contracts/http/openapi.yaml `/sleep`). What makes "no connection" reachable
 * from Wi-Fi without first walking the device back to Bluetooth.
 *
 * Returns `true` when the device acknowledged and is going down.
 *
 * THE CONNECTION DYING RIGHT AFTER THE 200 IS SUCCESS, NOT FAILURE. The device
 * answers first and only then tears its radios down, so the body settles this
 * call before the socket closes — the same shape as `postBluetooth()`'s
 * documented expected teardown. A subsequent request failing is the *proof*
 * it worked, and nothing here should retry into that silence: `withHttpRetries`
 * only retries a thrown error, and a 200 never throws.
 */
export async function postSleep(
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<boolean> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(`${baseUrl}/sleep`, { method: 'POST' }, timeoutMs);
    if (response.status === 500) {
      // Contract's only documented failure: the device could not begin the
      // sleep sequence (e.g. a USB host holds the card). It stays awake.
      return false;
    }
    if (!response.ok) {
      // Out of contract — a genuine fault, not a documented outcome.
      throw new Error(`Unexpected /sleep response: ${response.status}`);
    }
    const data = await response.json().catch(() => null);
    return SleepResultSchema.safeParse(data).success;
  }, options);
}

export async function uploadFile(
  file: { uri: string; name: string; type: string },
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<UploadResult> {
  const formData = new FormData();
  formData.append('file', {
    uri: file.uri,
    name: file.name,
    type: file.type,
  } as any);

  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(
      `${baseUrl}/upload`,
      {
        method: 'POST',
        body: formData,
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      },
      timeoutMs,
    );
    // Server responded — terminal for this attempt (no timeout retry).
    if (response.status === 507) {
      throw new Error('Device storage full');
    }
    if (!response.ok) {
      throw new Error(`Upload failed with status ${response.status}`);
    }
    const data = await response.json();
    return UploadResultSchema.parse(data);
  }, options);
}
