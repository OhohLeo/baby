import { PermissionsAndroid, Platform } from 'react-native';
// Relative, not aliased: `@/*` maps to `src/*` only, and this local Expo module
// lives outside `src/` because Expo autolinks `ui/modules` during prebuild.
import LocalNetwork from '../../modules/local-network';
import { SOFTAP_JOIN_TIMEOUT_MS } from '@/constants/ble';

/**
 * Joining the device's SoftAP from inside the app.
 *
 * ONE FILE, NOT `.android.ts` / `.ios.ts`. Jest here is `testEnvironment: 'node'`
 * with no platform-specific `moduleFileExtensions`, so
 * `jest.mock('@/services/network-binding')` could never resolve a `.android.ts`
 * variant — the two files this replaces were unreachable dead code. Platform
 * differences are `Platform` guards instead, which are testable.
 *
 * On anything other than Android the answer is `'unsupported'`, which the UI
 * renders as the manual "join the hotspot from Settings" instructions. No stub
 * file needed.
 */
export type JoinOutcome =
  | { kind: 'joined'; ssid: string }
  /** Consent dialog declined OR the AP was not found. Same UI answer either way. */
  | { kind: 'unavailable' }
  /** iOS/web, or Android below API 29. */
  | { kind: 'unsupported' }
  | { kind: 'permission' }
  | { kind: 'wifi-off' }
  | { kind: 'failed'; message: string };

/**
 * `NEARBY_WIFI_DEVICES` became the runtime gate for `WifiNetworkSpecifier` at
 * API 33. Below that, `CHANGE_WIFI_STATE` is manifest-only (declared in the
 * local module's own AndroidManifest.xml) and there is nothing to request.
 */
const NEARBY_WIFI_DEVICES_MIN_SDK = 33;

/** `WifiNetworkSpecifier` and the local-only network behaviour are API 29+. */
const WIFI_NETWORK_SPECIFIER_MIN_SDK = 29;

export function isLocalNetworkJoinSupported(): boolean {
  if (Platform.OS !== 'android' || LocalNetwork === null) {
    return false;
  }
  // Checked on both sides on purpose: `Platform.Version` is the SDK int on
  // Android, so the JS gate keeps this answer assertable off-device, while the
  // native `SDK_INT` check remains the authority.
  if (Number(Platform.Version) < WIFI_NETWORK_SPECIFIER_MIN_SDK) {
    return false;
  }
  return LocalNetwork.isSupported();
}

/**
 * Contextual runtime request, made at the moment the app is about to join —
 * never at startup. Returns true when there is nothing to ask for.
 */
export async function ensureJoinPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return false;
  }
  if (Number(Platform.Version) < NEARBY_WIFI_DEVICES_MIN_SDK) {
    return true;
  }
  try {
    const result = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.NEARBY_WIFI_DEVICES,
    );
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch (err: unknown) {
    console.warn('network-binding: NEARBY_WIFI_DEVICES request failed', err);
    return false;
  }
}

export async function joinLocalNetwork(options: {
  ssid: string;
  password: string;
  timeoutMs?: number;
}): Promise<JoinOutcome> {
  if (Platform.OS !== 'android' || LocalNetwork === null) {
    return { kind: 'unsupported' };
  }
  try {
    return await LocalNetwork.joinLocalNetwork(
      options.ssid,
      options.password,
      options.timeoutMs ?? SOFTAP_JOIN_TIMEOUT_MS,
    );
  } catch (err: unknown) {
    // The native module resolves every expected outcome, so a rejection here is
    // a genuine fault (missing manifest permission, dead app context) rather
    // than "the AP is not there" — keep the message so it is diagnosable.
    return { kind: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Idempotent. Anything that must talk HTTP to the device (a `POST /transport`
 * teardown, a final photo GET) has to run BEFORE this — once the process is
 * unbound there is no route to 192.168.4.1 at all.
 */
export async function releaseLocalNetwork(): Promise<void> {
  if (LocalNetwork === null) {
    return;
  }
  try {
    await LocalNetwork.releaseLocalNetwork();
  } catch (err: unknown) {
    console.warn('network-binding: releaseLocalNetwork failed', err);
  }
}

/** SSID this process is bound to, or null. Cheap enough to poll on resume. */
export function joinedSsid(): string | null {
  if (LocalNetwork === null) {
    return null;
  }
  return LocalNetwork.joinedSsid();
}

/**
 * The bound network went away — the documented consequence of the app being
 * backgrounded. Precise enough to re-join from, which is why the native module
 * emits it at all.
 */
export function addNetworkLostListener(listener: () => void): { remove: () => void } {
  if (LocalNetwork === null) {
    return { remove: () => undefined };
  }
  return LocalNetwork.addListener('onNetworkLost', listener);
}
