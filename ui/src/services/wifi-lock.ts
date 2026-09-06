import { Platform } from 'react-native';
// Relative, not aliased: `@/*` maps to `src/*` only, and this local Expo module
// lives outside `src/` because Expo autolinks `ui/modules` during prebuild.
import WifiLock from '../../modules/wifi-lock';

/**
 * Android Wi-Fi performance lock, held while a device has a live Wi-Fi link so
 * the phone's Wi-Fi power save stops beacon-pacing the camera's transfers (the
 * measured failure mode — see the module header in
 * `modules/wifi-lock/android/.../WifiLockModule.kt`).
 *
 * ONE FILE, NOT `.android.ts` — same Jest rationale as `services/hotspot.ts`.
 * On iOS/web both calls are no-ops: there is no equivalent public API, and the
 * lock is an optimisation, never a functional dependency.
 *
 * Both calls are idempotent, so callers may re-assert the desired state freely.
 */
export function acquireWifiLock(): void {
  if (Platform.OS !== 'android' || WifiLock === null) {
    return;
  }
  try {
    WifiLock.acquire();
  } catch (err: unknown) {
    console.warn('wifi-lock: acquire failed', err);
  }
}

export function releaseWifiLock(): void {
  if (Platform.OS !== 'android' || WifiLock === null) {
    return;
  }
  try {
    WifiLock.release();
  } catch (err: unknown) {
    console.warn('wifi-lock: release failed', err);
  }
}
