import { useEffect } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import type { Subscription } from 'react-native-ble-plx';
import * as ble from '@/services/ble';
import { BLE_HEARTBEAT_INTERVAL_MS } from '@/constants/ble';
import type { ConnectionState } from '@/types/device';

/**
 * BLE keep-alive heartbeat (feature.md §2).
 *
 * Writes `PING` to the Command characteristic on a fixed cadence while the link
 * is `connected` and the app is in the foreground. The interval is the only
 * write path — `PONG` is ignored here (the device's ack is already forwarded
 * by `subscribeStatusTokens`), so a missing `PONG` does not re-render the
 * device tile and is not a state transition.
 *
 * Stop triggers (any one): `btState` leaves `'connected'` (effect re-runs with
 * new deps and the previous closure clears its interval), the app is
 * backgrounded (`AppState !== 'active'`), `subscribeDisconnect` fires (the
 * authoritative "link just dropped" event — Objection 2 resolution), or
 * `subscribeGoingToSleep` fires (pre-sleep notice — the matching
 * `btState: 'sleeping'` reaction is the responsibility of `useSleepStatus`;
 * this hook stops the interval eagerly so no `PING` is sent after a sleep
 * notice even before the parent re-renders).
 *
 * A rejected `writePing` is `console.warn`'d and does NOT stop the interval —
 * a single transient BLE failure is not an authoritative disconnect signal
 * (feature.md §2 *Error-handling*). The interval keeps ticking; the eventual
 * `subscribeDisconnect` or `GOING_TO_SLEEP` resolves it.
 *
 * Effect deps `[deviceId, btState]` keep the closure pinned to the current
 * device; re-runs are idempotent (the previous cleanup clears the interval
 * and removes all subscriptions before the new effect installs its own).
 */
export function useHeartbeat(deviceId: string | null, btState: ConnectionState): void {
  useEffect(() => {
    if (deviceId === null || btState !== 'connected') {
      return;
    }

    let interval: ReturnType<typeof setInterval> | null = null;
    let disconnectSub: Subscription | null = null;
    let goingToSleepSub: Subscription | null = null;

    const tick = (): void => {
      ble.writePing(deviceId).catch((err: unknown) => {
        // Logged, not thrown: a single transient write failure is not an
        // authoritative disconnect. The interval keeps ticking so the next
        // attempt retries; the eventual `subscribeDisconnect` or
        // `GOING_TO_SLEEP` resolves it.
        console.warn('useHeartbeat: writePing failed', { deviceId, err });
      });
    };

    const start = (): void => {
      if (interval !== null) {
        return;
      }
      interval = setInterval(tick, BLE_HEARTBEAT_INTERVAL_MS);
    };

    const stop = (): void => {
      if (interval !== null) {
        clearInterval(interval);
        interval = null;
      }
    };

    // Start immediately only when the app is already in the foreground. The
    // AppState listener handles transitions out of and back into 'active'.
    if (AppState.currentState === 'active') {
      start();
    }

    const subscription = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'active') {
        start();
      } else {
        stop();
      }
    });

    // Eager stop triggers: don't wait for the parent to flip `btState`. The
    // subscription's own callback chain handles clearing the interval; the
    // parent's `updateDevice` reaction is the durable record of the state.
    disconnectSub = ble.subscribeDisconnect(deviceId, () => {
      stop();
    });
    goingToSleepSub = ble.subscribeGoingToSleep(deviceId, () => {
      stop();
    });

    return () => {
      stop();
      subscription.remove();
      disconnectSub?.remove();
      goingToSleepSub?.remove();
    };
  }, [deviceId, btState]);
}
