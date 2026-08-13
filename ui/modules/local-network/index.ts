import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

/**
 * Raw outcome of one `joinLocalNetwork` call, exactly as the Kotlin module
 * resolves it. `@/services/network-binding` is the only consumer; it maps this
 * onto the app-facing `JoinOutcome`.
 *
 * There is deliberately no "inconclusive"/"maybe" member: `onAvailable` is the
 * single success signal (see `LocalNetworkModule.kt`).
 */
export type NativeJoinOutcome =
  | { kind: 'joined'; ssid: string }
  | { kind: 'unavailable' }
  | { kind: 'unsupported' }
  | { kind: 'permission' }
  | { kind: 'wifi-off' }
  | { kind: 'failed'; message: string };

export type LocalNetworkEvents = {
  /** The bound network went away (backgrounding the app is the usual cause). */
  onNetworkLost: () => void;
  /** The request could not be satisfied — declined dialog, absent AP, timeout. */
  onNetworkUnavailable: () => void;
};

export type LocalNetworkModule = {
  /** False below API 29, where `WifiNetworkSpecifier` does not exist. */
  isSupported(): boolean;
  /** SSID this process is currently bound to, or null. */
  joinedSsid(): string | null;
  joinLocalNetwork(ssid: string, passphrase: string, timeoutMs: number): Promise<NativeJoinOutcome>;
  releaseLocalNetwork(): Promise<void>;
  addListener<Event extends keyof LocalNetworkEvents>(
    event: Event,
    listener: LocalNetworkEvents[Event],
  ): EventSubscription;
};

/**
 * `requireOptionalNativeModule` (not `requireNativeModule`) so importing this on
 * a platform where the module is not linked — iOS, web, or a Jest run — yields
 * `null` instead of throwing at module-evaluation time. Callers treat null as
 * `{ kind: 'unsupported' }`, which is the manual-join path.
 */
export default requireOptionalNativeModule<LocalNetworkModule>('LocalNetwork');
