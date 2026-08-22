import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

/**
 * Raw outcome of one `startHotspot` call, exactly as the Kotlin module resolves
 * it. `@/services/hotspot` is the only consumer; it maps this onto the
 * app-facing `HotspotOutcome`.
 *
 * The failure members are distinct rather than one `failed` because the remedies
 * differ and the app states them: turn Wi-Fi on, grant the permission, or turn
 * your own Personal Hotspot off.
 */
export type NativeHotspotOutcome =
  | { kind: 'started'; ssid: string; passphrase: string }
  | { kind: 'unsupported'; message?: string }
  | { kind: 'permission'; message?: string }
  | { kind: 'wifi-off'; message?: string }
  | { kind: 'tethering-active'; message?: string }
  | { kind: 'failed'; message?: string };

export type LocalHotspotEvents = {
  /**
   * The framework tore the hotspot down on its own — Wi-Fi switched off, the
   * user started their own tethering, or the OS reclaimed it. The device is
   * then associated to a network that no longer exists.
   */
  onHotspotStopped: () => void;
};

export type LocalHotspotModule = {
  /** False below API 26, where `startLocalOnlyHotspot` does not exist. */
  isSupported(): boolean;
  /** SSID of the hotspot this app currently owns, or null. */
  activeSsid(): string | null;
  startHotspot(): Promise<NativeHotspotOutcome>;
  stopHotspot(): Promise<void>;
  addListener<Event extends keyof LocalHotspotEvents>(
    event: Event,
    listener: LocalHotspotEvents[Event],
  ): EventSubscription;
};

/**
 * `requireOptionalNativeModule` (not `requireNativeModule`) so importing this on
 * a platform where the module is not linked — iOS, web, or a Jest run — yields
 * `null` instead of throwing at module-evaluation time. Callers treat null as
 * `{ kind: 'unsupported' }`, which is what hides the mode in the picker.
 */
export default requireOptionalNativeModule<LocalHotspotModule>('LocalHotspot');
