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
  /** A snapshot exists but its session, publication or link has expired. */
  old: boolean;
};

/** The device's latest reading, re-rendered the moment it becomes old. */
export function useBatteryReading(device: Device): BatteryView {
  const reading = useBatteryStore((state) => state.byDeviceId[device.id]);
  // `now` must be a real render input: with the React Compiler enabled, a
  // Date.now() read inside isBatteryCurrent would be memoized on `reading`
  // and the reading would never turn old on screen.
  const [now, setNow] = useState(Date.now);
  const receivedAt = reading?.receivedAt;
  useEffect(() => {
    if (receivedAt === undefined) return;
    const remaining = receivedAt + BATTERY_STALE_MS + 1 - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), remaining);
    return () => clearTimeout(timer);
  }, [receivedAt, device.id]);

  const usable = batteryTargetFor(device) !== null;
  const old =
    reading?.snapshot !== undefined &&
    (!usable || !isBatteryCurrent(reading, Math.max(now, receivedAt ?? now)));
  return { reading, old };
}
