import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import * as photoSync from '@/services/photo-sync';
import type { Device } from '@/types/device';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';

/**
 * Drives the background photo filler from the selected device and the app's
 * foreground state.
 *
 * Renders nothing and subscribes to nothing on purpose: mounted once in
 * `AppShell`, above the router, so filling continues while the user is on any
 * other screen — which is the entire point of doing it in the background. Read
 * the readout with `usePhotoSyncProgress` instead, wherever it is shown.
 */
export function usePhotoSyncEngine(device: Device | null): void {
  // Depend on the identity-stable fields, never on `device`: `updateDevice`
  // rebuilds the object on every patch (`normalizeDevice({...prev, ...updates})`),
  // so any TRANSPORT: token or status sync would otherwise re-run this effect
  // and restart the session mid-download. Same trap `PhotosScreen` documents.
  const deviceId = device?.id ?? null;
  const ip = device?.ip ?? null;
  const wifiState = device?.wifiState ?? null;
  const mode = device === null ? null : connectionModeOf(device);

  useEffect(() => {
    if (deviceId === null) {
      photoSync.setSession(null);
      return;
    }

    // Photo bytes are HTTP-only, and the HTTP surface exists only while Wi-Fi
    // is the active transport — the exclusivity invariant means the radio is
    // literally down in Bluetooth mode. `runnable: false` is therefore not a
    // degraded state to explain, it is the contract.
    //
    // `wifiState === 'error'` still counts as runnable, verbatim the
    // `previewReachable` rule in `PhotosScreen`: one failed `/health` probe
    // flips it while the route is usually fine, and stopping on that blip
    // throws away every byte of an in-flight download. A genuinely dead link
    // fails each request and the engine's own backoff walks out to 30 s.
    const wifi = mode !== null && isWifiMode(mode);
    const reachable = wifiState === 'connected' || wifiState === 'error';
    photoSync.setSession({
      deviceId,
      baseUrl: ip === null ? null : `http://${ip}`,
      runnable: wifi && ip !== null && reachable,
    });
  }, [deviceId, ip, wifiState, mode]);

  useEffect(() => {
    photoSync.setAppActive(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', (next) => {
      photoSync.setAppActive(next === 'active');
    });
    return () => {
      sub.remove();
    };
  }, []);
}

/**
 * The sync readout: counts and a phase, never per-request detail.
 *
 * The engine notifies only when one of these fields actually changes, so a
 * sweep of several hundred photos re-renders the header a few dozen times
 * rather than several hundred.
 */
export function usePhotoSyncProgress(): photoSync.SyncProgress {
  return useSyncExternalStore(
    photoSync.subscribeProgress,
    photoSync.getProgress,
    photoSync.getProgress,
  );
}
