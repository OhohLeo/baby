import { useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * The OS "reduce motion" preference, as one process-wide store.
 *
 * The value is global, but `ConnectionIcons` renders once per device row and
 * every BLE/mDNS scan result mounts one — a per-instance query plus native
 * listener would be N bridge round-trips and N live subscriptions for a single
 * boolean. One module-level subscription, opened on first use and kept for the
 * app's lifetime, serves them all.
 *
 * `useSyncExternalStore` rather than state + effect: it re-reads the snapshot
 * after subscribing, so a mount whose query resolves between render and
 * subscribe still sees the answer, with no setState in an effect body.
 */
let currentValue = false;
let subscribedToOs = false;
const listeners = new Set<() => void>();

function publish(value: boolean): void {
  if (value === currentValue) {
    return;
  }
  currentValue = value;
  listeners.forEach((notify) => {
    notify();
  });
}

function subscribe(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  if (!subscribedToOs) {
    subscribedToOs = true;
    // Optional-call guarded: react-native-web stubs vary by version, and a
    // missing implementation must degrade to "motion allowed", not crash.
    void AccessibilityInfo.isReduceMotionEnabled?.()?.then(publish);
    // Never removed: the listener outlives every individual subscriber and
    // there is exactly one for the whole app.
    AccessibilityInfo.addEventListener('reduceMotionChanged', publish);
  }
  return () => {
    listeners.delete(onStoreChange);
  };
}

const getSnapshot = (): boolean => currentValue;

export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
