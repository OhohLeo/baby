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

const DeviceTransportSchema = z.enum([
  'wifi_sta',
  'wifi_ap',
  'wifi_hotspot',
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
