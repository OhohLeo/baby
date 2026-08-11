import { DevicePrefs, DeviceStatus, UploadResult } from '@/types/device';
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

const ProvisioningStrategySchema = z.enum(['rejoin_first', 'scan_first']);

const DeviceStatusSchema = z.object({
  mode: z.enum(['STA', 'AP', 'HOTSPOT', 'IDLE']),
  current_transport: DeviceTransportSchema,
  provisioning_strategy: ProvisioningStrategySchema,
  ip: z.string().optional(),
  ssid: z.string().optional(),
  rssi: z.number().optional(),
  storage_free: z.number(),
});

const DevicePrefsSchema = z.object({
  provisioning_strategy: ProvisioningStrategySchema,
});

const UploadResultSchema = z.object({
  filename: z.string(),
  size: z.number(),
});

const CaptureSuccessSchema = z.object({ id: z.number() });

const TransportSwitchResultSchema = z.object({
  transport: z.enum(['ble', 'wifi']),
  state: z.enum(['switching', 'active']),
});

const HttpErrorSchema = z.object({ error: z.string() });

/**
 * Outcome of `POST /transport` (exclusive-energy-modes). Like `postCapture`,
 * the documented non-2xx answers are RETURNED, not thrown — `withHttpRetries`
 * only retries thrown (timeout/network) errors, so a 409
 * `SWITCH_IN_PROGRESS` / `CAPTURE_IN_PROGRESS` is never blind-retried.
 * - `'switching'` — accepted; for `transport:'ble'` the connection close that
 *   follows is the documented EXPECTED teardown (the body settles this call
 *   before the close, so no special casing is needed here).
 * - `'active'` — no-op switch to the already-active transport.
 * - `'rejected'` — 400 (unknown transport) or 409 (busy/lock); `error` carries
 *   the contract string (`SWITCH_IN_PROGRESS` / `CAPTURE_IN_PROGRESS` /
 *   `UPLOAD_IN_PROGRESS` / `UNKNOWN_TRANSPORT` fallback).
 * - `'failed'` — 503; the device reverted to the prior active transport.
 */
export type TransportSwitchOutcome =
  | { kind: 'switching'; transport: 'ble' | 'wifi' }
  | { kind: 'active'; transport: 'ble' | 'wifi' }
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

export async function putPrefs(
  prefs: DevicePrefs,
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<DevicePrefs> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(
      `${baseUrl}/prefs`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prefs),
      },
      timeoutMs,
    );
    if (response.status === 400) {
      // Validation error — do not retry.
      throw new Error('Unknown provisioning_strategy');
    }
    if (!response.ok) {
      throw new Error('Failed to update device preferences');
    }
    const data = await response.json();
    return DevicePrefsSchema.parse(data);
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
  } catch {
    // Exhausted retries (timeout / network) or unexpected throw.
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
 * `POST /transport {"transport": target}` — HTTP parity for the BLE
 * `SWITCH:<kind>` opcode. See {@link TransportSwitchOutcome} for the
 * returned-not-thrown mapping of the documented 200/400/409/503 answers.
 */
export async function postTransport(
  target: 'ble' | 'wifi',
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<TransportSwitchOutcome> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(
      `${baseUrl}/transport`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transport: target }),
      },
      timeoutMs,
    );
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
      throw new Error(`Unexpected /transport response: ${response.status}`);
    }
    const data = await response.json();
    const { transport, state } = TransportSwitchResultSchema.parse(data);
    return state === 'active' ? { kind: 'active', transport } : { kind: 'switching', transport };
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
