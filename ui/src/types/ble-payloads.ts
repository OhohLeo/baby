import { z } from 'zod';

export const ConnectedNotificationSchema = z.object({
  type: z.literal('CONNECTED'),
  mode: z.enum(['STA', 'AP', 'HOTSPOT']),
});

// Strict IPv4: each octet 0–255 (rejects e.g. 999.999.999.999).
const IPV4_REGEX = /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/;

export const IpReadyNotificationSchema = z.object({
  type: z.literal('IP_READY'),
  ip: z.string().regex(IPV4_REGEX),
});

export const ErrorWifiNotificationSchema = z.object({
  type: z.literal('ERROR_WIFI'),
});

export const TransferProgressNotificationSchema = z.object({
  type: z.literal('TRANSFER_PROGRESS'),
  percent: z.number().min(0).max(100),
});

export const BleNotificationSchema = z.discriminatedUnion('type', [
  ConnectedNotificationSchema,
  IpReadyNotificationSchema,
  ErrorWifiNotificationSchema,
  TransferProgressNotificationSchema,
]);

export type ConnectedNotification = z.infer<typeof ConnectedNotificationSchema>;
export type IpReadyNotification = z.infer<typeof IpReadyNotificationSchema>;
export type ErrorWifiNotification = z.infer<typeof ErrorWifiNotificationSchema>;
export type TransferProgressNotification = z.infer<typeof TransferProgressNotificationSchema>;
export type BleNotification = z.infer<typeof BleNotificationSchema>;

export function parseNotification(raw: string): BleNotification | null {
  if (raw.startsWith('CONNECTED:')) {
    const mode = raw.substring(10);
    const result = ConnectedNotificationSchema.safeParse({ type: 'CONNECTED', mode });
    return result.success ? result.data : null;
  }

  if (raw.startsWith('IP_READY:')) {
    const ip = raw.substring(9);
    const result = IpReadyNotificationSchema.safeParse({ type: 'IP_READY', ip });
    return result.success ? result.data : null;
  }

  if (raw === 'ERROR_WIFI') {
    const result = ErrorWifiNotificationSchema.safeParse({ type: 'ERROR_WIFI' });
    return result.success ? result.data : null;
  }

  if (raw.startsWith('TRANSFER_PROGRESS:')) {
    const percent = parseInt(raw.substring(18), 10);
    const result = TransferProgressNotificationSchema.safeParse({
      type: 'TRANSFER_PROGRESS',
      percent,
    });
    return result.success ? result.data : null;
  }

  return null;
}
