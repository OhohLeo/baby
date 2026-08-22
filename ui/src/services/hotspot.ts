import { PermissionsAndroid, Platform } from 'react-native';
// Relative, not aliased: `@/*` maps to `src/*` only, and this local Expo module
// lives outside `src/` because Expo autolinks `ui/modules` during prebuild.
import LocalHotspot from '../../modules/local-hotspot';

/**
 * Creating a local-only Wi-Fi hotspot on THIS phone, for the camera to join.
 *
 * ONE FILE, NOT `.android.ts` / `.ios.ts`. Jest here is `testEnvironment: 'node'`
 * with no platform-specific `moduleFileExtensions`, so
 * `jest.mock('@/services/hotspot')` could never resolve a `.android.ts` variant.
 * Platform differences are `Platform` guards instead, which are testable.
 *
 * On anything other than Android the answer is `'unsupported'`, and the picker
 * hides the mode rather than offering a control that cannot work.
 */
export type HotspotOutcome =
  | { kind: 'started'; ssid: string; passphrase: string }
  /** iOS/web, or Android below API 26. */
  | { kind: 'unsupported' }
  | { kind: 'permission' }
  | { kind: 'wifi-off' }
  /** The user's own Personal Hotspot is already running — only one may exist. */
  | { kind: 'tethering-active' }
  | { kind: 'failed'; message: string };

/**
 * `NEARBY_WIFI_DEVICES` became the runtime gate for `startLocalOnlyHotspot` at
 * API 33; below that it is `ACCESS_FINE_LOCATION`.
 */
const NEARBY_WIFI_DEVICES_MIN_SDK = 33;

/** `startLocalOnlyHotspot` is API 26+. */
const LOCAL_ONLY_HOTSPOT_MIN_SDK = 26;

export function isHotspotSupported(): boolean {
  if (Platform.OS !== 'android' || LocalHotspot === null) {
    return false;
  }
  // Checked on both sides on purpose: `Platform.Version` is the SDK int on
  // Android, so the JS gate keeps this answer assertable off-device, while the
  // native `SDK_INT` check remains the authority.
  if (Number(Platform.Version) < LOCAL_ONLY_HOTSPOT_MIN_SDK) {
    return false;
  }
  return LocalHotspot.isSupported();
}

/**
 * Contextual runtime request, made at the moment the app is about to raise the
 * hotspot — never at startup.
 */
export async function ensureHotspotPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return false;
  }
  const permission =
    Number(Platform.Version) >= NEARBY_WIFI_DEVICES_MIN_SDK
      ? PermissionsAndroid.PERMISSIONS.NEARBY_WIFI_DEVICES
      : PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
  try {
    const result = await PermissionsAndroid.request(permission);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch (err: unknown) {
    console.warn('hotspot: runtime permission request failed', err);
    return false;
  }
}

/**
 * Raise the hotspot and read back the credentials the framework generated for
 * it. The caller forwards them to the device over BLE.
 *
 * The permission is requested here rather than by the caller so that every
 * entry point gets the same contextual prompt — and so a denial is reported as
 * `'permission'` instead of surfacing as an opaque native failure.
 */
export async function startHotspot(): Promise<HotspotOutcome> {
  if (!isHotspotSupported() || LocalHotspot === null) {
    return { kind: 'unsupported' };
  }
  if (!(await ensureHotspotPermission())) {
    return { kind: 'permission' };
  }
  try {
    const outcome = await LocalHotspot.startHotspot();
    if (outcome.kind === 'started') {
      return { kind: 'started', ssid: outcome.ssid, passphrase: outcome.passphrase };
    }
    if (outcome.kind === 'failed') {
      return { kind: 'failed', message: outcome.message ?? 'startLocalOnlyHotspot failed' };
    }
    return { kind: outcome.kind };
  } catch (err: unknown) {
    return { kind: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Idempotent, and safe to call when nothing is up.
 *
 * ORDERING RULE: anything that must still talk HTTP to the device belongs
 * BEFORE this — once the hotspot is down the device's network is gone.
 */
export async function stopHotspot(): Promise<void> {
  if (LocalHotspot === null) {
    return;
  }
  try {
    await LocalHotspot.stopHotspot();
  } catch (err: unknown) {
    console.warn('hotspot: stop failed', err);
  }
}

/** SSID of the hotspot this app currently owns, or null. */
export function activeHotspotSsid(): string | null {
  return LocalHotspot?.activeSsid() ?? null;
}

/** Fires when the framework tears the hotspot down on its own. */
export function addHotspotStoppedListener(listener: () => void): { remove: () => void } {
  if (LocalHotspot === null) {
    return { remove: () => {} };
  }
  return LocalHotspot.addListener('onHotspotStopped', listener);
}
