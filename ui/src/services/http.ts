import { DeviceStatus, UploadResult } from '@/types/device';
import type { PhotoIndexPage } from '@/types/photo';
import {
  type CameraSettings,
  type CameraSettingsReport,
  parseCameraSettingsObject,
} from '@/utils/camera-settings';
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
  'wifi_hotspot',
  'ble',
  'idle',
  'ethernet_reserved',
]);

// zod strips unknown keys, so a firmware reporting fields this app does not
// model (older builds still emitted `provisioning_strategy` here) parses fine
// — exactly the tolerance we want across firmware versions.
const DeviceStatusSchema = z.object({
  mode: z.enum(['STA', 'HOTSPOT', 'IDLE']),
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

// Runtime gate on `GET /photos`. One entry per photo the device holds; `bytes`
// is the FULL photo's size, which is the only size the contract reports.
//
// No timestamp, and there cannot be one: the device has no wall clock (the
// contract's only temporal quantity is `LogStreamEvent.time`, device uptime).
// Dating a photo is the phone's job — see `photo-index-store`.
const PhotoIndexEntrySchema = z.object({
  id: z.number().int().min(0),
  bytes: z.number().int().min(0),
});

const PhotoReleaseResultSchema = z.object({
  deleted: z.number().int().min(0),
  freed: z.number().int().min(0),
});

const PhotoIndexPageSchema = z.object({
  latest: z.number().int().min(0),
  photos: z.array(PhotoIndexEntrySchema),
});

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
 * Outcome of `POST /capture` over the Wi-Fi HTTP path. `'captured'` carries
 * the id straight from the response — there is no `PHOTO:<id>` BLE token on
 * this path, since BLE is fully torn down while Wi-Fi is up.
 */
export type CaptureOutcome =
  { kind: 'captured'; id: number } | { kind: 'in_progress' } | { kind: 'failed' };

// Bracket access avoids Expo babel rewriting `process.env.EXPO_*` into
// `expo/virtual/env` (which Jest cannot parse).
const API_BASE = process.env['EXPO_PUBLIC_API_URL'] ?? 'http://baby.local';

/**
 * The documented answers to `PUT /camera`. `rejected` is a 400: the value was
 * not allowed and the device changed nothing.
 */
export type CameraSettingsOutcome =
  | { kind: 'applied'; settings: CameraSettingsReport }
  | { kind: 'rejected' }
  | { kind: 'unavailable' };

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
 * `GET /camera` — the camera settings in force, plus read-only facts about the
 * fitted sensor.
 *
 * Returns `null` rather than throwing when the device answers something the
 * contract does not describe, or a body that fails validation: a settings panel
 * that cannot read is a panel that shows nothing, not a crash. Genuine
 * transport failures still throw, so `withHttpRetries` can retry them.
 */
export async function fetchCameraSettings(
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<CameraSettingsReport | null> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(`${baseUrl}/camera`, { method: 'GET' }, timeoutMs);
    if (response.status === 503) {
      return null; // camera unavailable — a real, current answer
    }
    if (!response.ok) {
      throw new Error(`Unexpected GET /camera response: ${response.status}`);
    }
    return parseCameraSettingsObject(await response.json());
  }, options);
}

/**
 * `PUT /camera` — apply a partial update; omitted fields are left unchanged.
 *
 * 400 is a documented answer meaning "that value is not allowed, and NOTHING
 * was changed", so it is RETURNED as `{kind: 'rejected'}` rather than thrown —
 * `withHttpRetries` only retries thrown errors, and re-sending a value the
 * device has already refused would just fail three more times.
 *
 * On success the device echoes the settings NOW in force, which may differ from
 * what was sent if it clamped a value the fitted sensor cannot reach. Callers
 * must render the echo, not their own optimistic copy.
 */
export async function putCameraSettings(
  patch: Partial<CameraSettings>,
  baseUrl: string = API_BASE,
  options?: HttpRequestOptions,
): Promise<CameraSettingsOutcome> {
  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(
      `${baseUrl}/camera`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
      timeoutMs,
    );
    if (response.status === 400) {
      return { kind: 'rejected' };
    }
    if (response.status === 503) {
      return { kind: 'unavailable' };
    }
    if (!response.ok) {
      throw new Error(`Unexpected PUT /camera response: ${response.status}`);
    }
    const settings = parseCameraSettingsObject(await response.json());
    return settings === null ? { kind: 'unavailable' } : { kind: 'applied', settings };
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

/**
 * `GET /photos` — the photo index: which photos the device holds and how large
 * each one is, newest first. Never pixels.
 *
 * Two cursors for two genuinely different needs: `after` refreshes (only what
 * has appeared since the id the caller already knows) and `before` walks
 * backwards through an archive still being discovered, a page at a time. They
 * are opposite directions of travel, so passing both is a caller error.
 *
 * A `404` is reported as an EMPTY index rather than an error, and that is the
 * important line in this function: firmware predating this endpoint answers 404
 * for it, and a library that renders "no photos yet" against such a device is
 * telling the truth, while one that renders a failure banner is not. There is
 * nothing the user could do about it either way.
 *
 * Genuine transport failures still throw, so `withHttpRetries` can retry them,
 * and a body that fails validation throws too — an index the app cannot trust
 * must not be merged into the store, where it would outlive the session.
 */
export async function fetchPhotoIndex(
  baseUrl: string = API_BASE,
  params: { after?: number; before?: number; limit?: number } = {},
  options?: HttpRequestOptions,
): Promise<PhotoIndexPage> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      query.set(key, String(value));
    }
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : '';

  return withHttpRetries(async (timeoutMs) => {
    const response = await fetchWithTimeout(`${baseUrl}/photos${suffix}`, undefined, timeoutMs);
    if (response.status === 404) {
      return { latest: 0, photos: [] };
    }
    if (!response.ok) {
      throw new Error(`Unexpected /photos response: ${response.status}`);
    }
    const data = await response.json();
    return PhotoIndexPageSchema.parse(data);
  }, options);
}

/**
 * `DELETE /photos?before=<id>` — tell the device it can let go of everything
 * below `before`, because this phone has it.
 *
 * Returns `null` rather than throwing on ANY failure, including a device that
 * does not implement the endpoint. Releasing is housekeeping: nothing the user
 * asked for depends on it, the device simply keeps its photos a little longer,
 * and the next pass tries again. A thrown error here would surface as a failure
 * of the download that had in fact succeeded.
 *
 * The caller must have verified on its own storage that it holds every photo in
 * the range — see `photo-release.ts`. This function does not and cannot check
 * that.
 */
export async function releasePhotos(
  baseUrl: string,
  before: number,
  options?: HttpRequestOptions,
): Promise<{ deleted: number; freed: number } | null> {
  try {
    return await withHttpRetries(async (timeoutMs) => {
      const response = await fetchWithTimeout(
        `${baseUrl}/photos?before=${before}`,
        { method: 'DELETE' },
        timeoutMs,
      );
      if (!response.ok) {
        // Includes the 404/405 a device predating this endpoint answers, and
        // the 503 it answers while the card is busy. Both mean "not now".
        return null;
      }
      const data = await response.json();
      return PhotoReleaseResultSchema.parse(data);
    }, options);
  } catch (err) {
    console.warn('releasePhotos failed', err);
    return null;
  }
}
