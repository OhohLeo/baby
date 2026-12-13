import { subscribeStatusTokens, queryBatteryStatus } from '@/services/ble';
import { fetchBatteryStatus } from '@/services/http';
import { useBatteryStore } from '@/stores/battery-store';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import type { Device } from '@/types/device';

export type BatteryTarget = { id: string; onWifi: boolean; ip?: string };
type Session = {
  target: BatteryTarget;
  generation: number;
  pending: Promise<void> | null;
  cancel: (() => void) | null;
};
const sessions = new Map<string, Session>();
const REQUEST_TIMEOUT_MS = 4000;

/** Read only the currently usable exclusive transport; optional telemetry never reconnects it. */
export function batteryTargetFor(device: Device | null): BatteryTarget | null {
  if (device === null || device.connectionSwitch?.state === 'switching') return null;
  const mode = connectionModeOf(device);
  if (isWifiMode(mode)) {
    return device.wifiState === 'connected' && device.ip
      ? { id: device.id, ip: device.ip, onWifi: true }
      : null;
  }
  return mode === 'bluetooth' && device.btState === 'connected'
    ? { id: device.id, onWifi: false }
    : null;
}

export function startBatterySession(target: BatteryTarget): () => void {
  const previous = sessions.get(target.id);
  previous?.cancel?.();
  const generation = useBatteryStore.getState().beginSession(target.id);
  const session: Session = { target, generation, pending: null, cancel: null };
  sessions.set(target.id, session);
  return () => {
    if (sessions.get(target.id) !== session) return;
    sessions.delete(target.id);
    session.cancel?.();
    useBatteryStore.getState().endSession(target.id, generation);
  };
}

/** One bounded request shared by session initialization and the refresh action. */
export function refreshBattery(deviceId: string): Promise<void> {
  const session = sessions.get(deviceId);
  if (!session) return Promise.resolve();
  if (session.pending) return session.pending;
  const store = useBatteryStore.getState();
  const revision = store.byDeviceId[deviceId]?.revision ?? 0;
  store.startRefresh(deviceId, session.generation);

  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  session.pending = promise;
  let finished = false;
  let off = (): void => {};
  let removeSubscription = (): void => {};
  const finish = (success: boolean): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    off();
    removeSubscription();
    session.pending = null;
    session.cancel = null;
    useBatteryStore.getState().finishRefresh(deviceId, session.generation, revision, success);
    resolve();
  };
  const timer = setTimeout(() => finish(false), REQUEST_TIMEOUT_MS);
  session.cancel = () => finish(false);
  const current = (): boolean => sessions.get(deviceId) === session && !finished;

  if (session.target.onWifi) {
    void fetchBatteryStatus(`http://${session.target.ip}`)
      .then((snapshot) => {
        if (!current()) return;
        const state = useBatteryStore.getState();
        // A newer event is authoritative, even if an older HTTP response arrives later.
        if (snapshot !== null && state.byDeviceId[deviceId]?.revision === revision) {
          state.acceptSnapshot(deviceId, snapshot);
        }
        finish(snapshot !== null);
      })
      .catch(() => finish(false));
  } else {
    // Existing always-mounted BLE status-effects validates and records the reply.
    off = useBatteryStore.subscribe((state) => {
      if (current() && state.byDeviceId[deviceId]?.revision !== revision) finish(true);
    });
    try {
      // Await CCCD readiness on Web Bluetooth, rather than losing the initial reply.
      const subscription = subscribeStatusTokens(deviceId, () => {});
      removeSubscription = () => subscription.remove();
      void subscription.ready
        .then(async () => {
          if (current()) await queryBatteryStatus(deviceId);
        })
        .catch(() => finish(false));
    } catch {
      finish(false);
    }
  }
  return promise;
}
