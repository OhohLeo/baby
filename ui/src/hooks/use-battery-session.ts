import { useEffect } from 'react';
import { AppState } from 'react-native';
import { batteryTargetFor, refreshBattery, startBatterySession } from '@/services/battery-session';
import type { Device } from '@/types/device';

/** Initial/foreground snapshots complement the device's periodic status events. */
export function useBatterySession(device: Device | null): void {
  const target = batteryTargetFor(device);
  const id = target?.id;
  const ip = target?.ip;
  const onWifi = target?.onWifi ?? false;
  useEffect(() => {
    if (id === undefined) return;
    const stop = startBatterySession({ id, ip, onWifi });
    if (AppState.currentState === 'active') void refreshBattery(id);
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refreshBattery(id);
    });
    return () => {
      appState.remove();
      stop();
    };
  }, [id, ip, onWifi]);
}
