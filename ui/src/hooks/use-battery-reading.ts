import { useEffect, useState } from 'react';
import {
  useBatteryStore,
  BATTERY_STALE_MS,
  isBatteryCurrent,
  type BatteryReading,
} from '@/stores/battery-store';
import { batteryTargetFor } from '@/services/battery-session';
import type { Device } from '@/types/device';

export type BatteryView = {
  reading: BatteryReading | undefined;
  /** A live transport can refresh this device's battery. */
  usable: boolean;
  /** A snapshot exists but its session, publication or link has expired. */
  old: boolean;
};

/** The device's latest reading, re-rendered the moment it becomes old. */
export function useBatteryReading(device: Device): BatteryView {
  const reading = useBatteryStore((state) => state.byDeviceId[device.id]);
  const [, setClock] = useState(0);
  const receivedAt = reading?.receivedAt;
  useEffect(() => {
    if (receivedAt === undefined) return;
    const remaining = receivedAt + BATTERY_STALE_MS + 1 - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setClock((clock) => clock + 1), remaining);
    return () => clearTimeout(timer);
  }, [receivedAt, device.id]);

  const usable = batteryTargetFor(device) !== null;
  const old = reading?.snapshot !== undefined && (!usable || !isBatteryCurrent(reading));
  return { reading, usable, old };
}
