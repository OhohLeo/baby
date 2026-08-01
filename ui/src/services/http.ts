import { DevicePrefs, DeviceStatus, UploadResult } from '@/types/device';
import { z } from 'zod';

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

const API_BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://baby.local';

export async function fetchStatus(baseUrl: string = API_BASE): Promise<DeviceStatus> {
  const response = await fetch(`${baseUrl}/status`);
  if (!response.ok) {
    throw new Error('Failed to fetch device status');
  }
  const data = await response.json();
  return DeviceStatusSchema.parse(data);
}

export async function putPrefs(
  prefs: DevicePrefs,
  baseUrl: string = API_BASE,
): Promise<DevicePrefs> {
  const response = await fetch(`${baseUrl}/prefs`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(prefs),
  });
  if (response.status === 400) {
    throw new Error('Unknown provisioning_strategy');
  }
  if (!response.ok) {
    throw new Error('Failed to update device preferences');
  }
  const data = await response.json();
  return DevicePrefsSchema.parse(data);
}

export async function fetchHealth(baseUrl: string = API_BASE): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);

    const response = await fetch(`${baseUrl}/health`, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) {
      return false;
    }

    const data = await response.json();
    return data.status === 'ok';
  } catch {
    return false;
  }
}

export async function uploadFile(
  file: { uri: string; name: string; type: string },
  baseUrl: string = API_BASE,
): Promise<UploadResult> {
  const formData = new FormData();
  formData.append('file', {
    uri: file.uri,
    name: file.name,
    type: file.type,
  } as any);

  const maxRetries = 3;
  const delays = [200, 400, 800];
  let lastError: unknown;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/upload`, {
        method: 'POST',
        body: formData,
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });
    } catch (error) {
      // Transport failure — retry with exponential back-off.
      lastError = error;
      if (attempt < maxRetries - 1) {
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
        continue;
      }
      throw error;
    }

    // Server responded — these are terminal, do not retry.
    if (response.status === 507) {
      throw new Error('Device storage full');
    }
    if (!response.ok) {
      throw new Error(`Upload failed with status ${response.status}`);
    }
    const data = await response.json();
    return UploadResultSchema.parse(data);
  }

  throw lastError ?? new Error('Upload failed after all retries');
}
