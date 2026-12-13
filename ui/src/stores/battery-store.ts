import { create } from 'zustand';
import { parseBatteryObject, type BatteryStatus } from '@/utils/battery-status';

export const BATTERY_STALE_MS = 20_000;

export type BatteryReading = {
  snapshot?: BatteryStatus;
  receivedAt?: number;
  revision: number;
  session: number;
  active: boolean;
  fresh: boolean;
  refreshing: boolean;
};

type BatteryState = {
  byDeviceId: Record<string, BatteryReading>;
  beginSession: (deviceId: string) => number;
  endSession: (deviceId: string, session: number) => void;
  acceptSnapshot: (deviceId: string, snapshot: unknown, receivedAt?: number) => boolean;
  startRefresh: (deviceId: string, session: number) => void;
  finishRefresh: (deviceId: string, session: number, revision: number, success: boolean) => void;
};

/** Telemetry is ephemeral: updating it must not write remembered devices to disk. */
export const useBatteryStore = create<BatteryState>((set, get) => {
  const patch = (id: string, session: number, updates: Partial<BatteryReading>): void => {
    const entry = get().byDeviceId[id];
    if (!entry?.active || entry.session !== session) return;
    set((state) => ({ byDeviceId: { ...state.byDeviceId, [id]: { ...entry, ...updates } } }));
  };
  return {
    byDeviceId: {},
    beginSession: (id) => {
      const previous = get().byDeviceId[id];
      const session = (previous?.session ?? 0) + 1;
      set((state) => ({
        byDeviceId: {
          ...state.byDeviceId,
          [id]: {
            ...previous,
            session,
            revision: previous?.revision ?? 0,
            active: true,
            fresh: false,
            refreshing: false,
          },
        },
      }));
      return session;
    },
    endSession: (id, session) =>
      patch(id, session, { active: false, fresh: false, refreshing: false }),
    acceptSnapshot: (id, value, receivedAt = Date.now()) => {
      const snapshot = parseBatteryObject(value);
      const entry = get().byDeviceId[id];
      if (snapshot === null || !entry?.active) return false;
      patch(id, entry.session, { snapshot, receivedAt, revision: entry.revision + 1, fresh: true });
      return true;
    },
    startRefresh: (id, session) => patch(id, session, { refreshing: true }),
    finishRefresh: (id, session, revision, success) => {
      const entry = get().byDeviceId[id];
      patch(id, session, {
        refreshing: false,
        ...(!success && entry?.revision === revision ? { fresh: false } : {}),
      });
    },
  };
});

export function isBatteryCurrent(reading: BatteryReading | undefined, now = Date.now()): boolean {
  return (
    reading !== undefined &&
    reading.active &&
    reading.fresh &&
    reading.receivedAt !== undefined &&
    now - reading.receivedAt <= BATTERY_STALE_MS
  );
}
