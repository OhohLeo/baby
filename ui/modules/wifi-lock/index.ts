import { requireOptionalNativeModule } from 'expo-modules-core';

export type WifiLockModule = {
  /** Idempotent (the native lock is not reference counted). Returns whether the lock is held. */
  acquire(): boolean;
  /** Idempotent, safe when nothing is held. */
  release(): void;
  isHeld(): boolean;
};

/**
 * `requireOptionalNativeModule` (not `requireNativeModule`) so importing this on
 * a platform where the module is not linked — iOS, web, or a Jest run — yields
 * `null` instead of throwing at module-evaluation time.
 */
export default requireOptionalNativeModule<WifiLockModule>('WifiLock');
