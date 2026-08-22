import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  SOFTAP_BLE_RECONNECT_DELAY_MS,
  SOFTAP_FALLBACK_TRANSPORT_POST_TIMEOUT_MS,
  SOFTAP_HEALTH_RETRY_DELAYS_MS,
  SOFTAP_HEALTH_TIMEOUTS_MS,
  SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS,
  SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS,
  SOFTAP_JOINED_HEALTH_TIMEOUTS_MS,
  SOFTAP_JOIN_TIMEOUT_MS,
  SOFTAP_JOIN_UNAVAILABLE_RETRIES,
  SOFTAP_JOIN_UNAVAILABLE_RETRY_DELAY_MS,
  SOFTAP_PASSWORD,
  SOFTAP_SSID,
  SOFTAP_STATUS_POLL_INTERVAL_MS,
  SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES,
  SOFTAP_STATUS_POLL_TIMEOUT_MS,
} from '@/constants/ble';
import { fetchHealth, fetchStatus, postBluetooth } from '@/services/http';
import {
  addNetworkLostListener,
  ensureJoinPermission,
  isLocalNetworkJoinSupported,
  joinLocalNetwork,
  joinedSsid,
  releaseLocalNetwork,
} from '@/services/network-binding';
import type { ApJoinState, Device, ConnectionSwitch, ConnectionSwitchStep } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';
import {
  connectedDeviceUpdate,
  connectionModeWifiUpdate,
  connectionSwitchFailedUpdate,
  httpRetryDeviceHooks,
  softApLostUpdate,
  statusSyncUpdate,
  wifiReachabilityErrorUpdate,
} from '@/utils/wifi-provisioning';

type UpdateDevice = (deviceId: string, updates: Partial<Device>) => void;

/**
 * How many times a lost AP is chased before giving up and telling the user to
 * join by hand. Bounded so a genuinely gone AP (device asleep, out of range)
 * cannot spin `requestNetwork` forever.
 */
const SOFTAP_REJOIN_MAX = 3;

/**
 * Live "retry the automatic join" handlers, keyed by device id.
 *
 * Module scope rather than context because the requester (`ConnectionModal`, on the
 * Settings screen) and the owner (`useSoftApJoin`, mounted from `DeviceBleSession`
 * under `AppShell`) are on opposite sides of the tree, and the retry MUST happen
 * inside the hook: it owns the binding and its release, so a join started from
 * the modal would be unbound again the moment the user navigates to Photos.
 */
const rejoinRequests = new Map<string, () => void>();

/** User-initiated retry of the automatic join. No-op if no session is listening. */
export function requestSoftApRejoin(deviceId: string): void {
  rejoinRequests.get(deviceId)?.();
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Joins the device's SoftAP from inside the app, binds this process to it, and
 * keeps that binding alive for as long as the device says it is on `wifi_ap`.
 *
 * WHY IT LIVES AT APPSHELL LEVEL (mounted from `DeviceBleSession`)
 * It must NOT live in the connection modal. The Maestro journey — and any real user —
 * taps Photos straight after starting the hotspot, which unmounts
 * `SettingsScreen`; a `releaseLocalNetwork()` in that cleanup would unbind the
 * network at the exact moment the user reaches the screen that needs it.
 * `DeviceBleSession` is rendered per remembered device from `AppShell` and is
 * never unmounted by navigation.
 *
 * TRIGGER
 * The transition into `currentTransport === 'wifi_ap'` with an `ip` — which
 * `useDeviceBleSession` → `applyBleV2StatusToken` already sets from the
 * `TRANSPORT:wifi_ap` notify. That is independent of the modal's lifetime, so
 * the join survives navigation away from Settings.
 *
 * TEARDOWN ORDERING (matters)
 * Anything that must talk HTTP to the device during teardown — a future "Stop
 * hotspot" issuing `POST /bluetooth`, a last photo GET — has
 * to run BEFORE `releaseLocalNetwork()`. After the unbind there is no route to
 * 192.168.4.1 at all. The firmware's `SOFTAP_TEARDOWN_GRACE_MS` is what makes
 * that ordering survivable on the device side (it keeps pumping
 * `handleClient()` so the response flushes before the radio drops).
 *
 * BLE IS NOT A GATE (connection model)
 * The effect used to require `btState === 'connected'` too, and released the
 * binding the moment BLE dropped. Under the current connection model that is
 * wrong: on EVERY successful Wi-Fi bring-up the firmware FULLY TEARS BLE
 * DOWN — advertising and central — unconditionally (the exclusivity
 * invariant; no station-associated/HTTP-served handshake is involved), and
 * restores it only after `SOFTAP_IDLE_TIMEOUT_MS` of HTTP silence or a
 * `POST /bluetooth`. That BLE drop is therefore EXPECTED
 * and must not unbind the network out from under `wifi_ap` — the only
 * transport left at that point is this HTTP binding. The effect gates purely
 * on `currentTransport === 'wifi_ap'` + `ip`; see `useDeviceBleSession`'s
 * `isSoftApRef` guard for the matching change on the BLE-session side (a
 * `link-lost` while on `wifi_ap` is treated as silent, not a fault).
 *
 * FALLBACK EDGE (SoftAP → BLE)
 * Two independent signals mean the AP is actually gone, not just a blip:
 * `onNetworkLost` firing repeatedly until the re-join budget is exhausted, or
 * the background `/status` poll (below) missing
 * `SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES` in a row. Either one calls
 * `softApLostUpdate()` (moves `currentTransport` off `'wifi_ap'`, which tears
 * this effect down through its normal cleanup — no direct
 * `releaseLocalNetwork()` call needed) and nudges a BLE reconnect so
 * `useDeviceBleSession` picks the session back up on its own.
 *
 * The one refinement to that ordering: when the fallback fires while the
 * binding may STILL WORK (`health-verify-failed`, `status-poll-exhausted` —
 * the device may be reachable, just not proven), a best-effort
 * `POST /bluetooth` goes out FIRST, over the still-bound
 * network, per the teardown-ordering rule above. Without it the device stays
 * in AP mode with BLE torn down until `SOFTAP_IDLE_TIMEOUT_MS` (160 s)
 * expires, and the BLE nudge below cannot possibly succeed — the app and the
 * device deadlock on opposite transports. `rejoin-exhausted` skips the POST:
 * the network is provably unbound by then, so there is no route to post over.
 *
 * STATUS POLL LIFETIME (why it stops on background)
 * Every `/status` request that lands is itself HTTP activity, which resets
 * the firmware's idle deadline. Polling forever would therefore keep the AP
 * alive forever and the idle timeout would never do its job. Polling instead
 * runs ONLY while joined AND the app is foregrounded — see
 * `SOFTAP_STATUS_POLL_INTERVAL_MS`'s doc comment for the numbers.
 */
export function useSoftApJoin(device: Device | null, updateDevice: UpdateDevice): void {
  const deviceId = device?.id ?? null;
  const deviceIp = device?.ip ?? null;
  const isSoftAp = device?.currentTransport === 'wifi_ap';

  // Read inside long-lived listeners without making them an effect dependency:
  // re-running the effect would release the network and re-join from scratch.
  const apJoinStateRef = useRef<ApJoinState | undefined>(device?.apJoinState);
  useEffect(() => {
    apJoinStateRef.current = device?.apJoinState;
  }, [device?.apJoinState]);

  // Snapshot of the full Device, for the BLE-reconnect nudge only (it needs
  // `.transport`/`.id`, not the Wi-Fi fields this hook itself owns). A ref for
  // the same reason as `apJoinStateRef`: reading it must not add `device`
  // itself as an effect dependency.
  const deviceRef = useRef<Device | null>(device);
  useEffect(() => {
    deviceRef.current = device;
  }, [device]);

  useEffect(() => {
    if (deviceId === null || deviceIp === null || !isSoftAp) {
      return;
    }

    let cancelled = false;
    let inFlight = false;
    let rejoins = 0;
    // An `onNetworkLost` that lands while a join/probe is in flight must not be
    // dropped (the flap case) — it re-arms exactly one follow-up re-join, run
    // from `runJoin`'s finally.
    let pendingRejoin = false;
    // The status poll must not race the health verify on a link that is not
    // yet proven — set once `/health` answers, cleared on every new join.
    let healthVerified = false;
    let statusPollTimer: ReturnType<typeof setInterval> | null = null;
    let statusPollFailures = 0;

    /**
     * Connection-mode switch state, read off `deviceRef` inside the long-lived
     * poll/rejoin closures (a dependency would tear the join down and restart
     * it). While a WI-FI switch runs this hook owns the resolution (health OK ⇒
     * Wi-Fi mode, failure ⇒ surfaced); while a BLUETOOTH switch runs the AP going away is
     * the EXPECTED teardown, so the fallback/poll-miss machinery must stand
     * down instead of declaring the AP lost and clobbering `switchToBluetooth`.
     */
    const connectionSwitchNow = (): ConnectionSwitch | undefined =>
      deviceRef.current?.connectionSwitch;
    const bluetoothSwitchInFlight = (): boolean => connectionSwitchNow()?.target === 'bluetooth';

    const stopStatusPoll = (): void => {
      if (statusPollTimer !== null) {
        clearInterval(statusPollTimer);
        statusPollTimer = null;
      }
    };

    /**
     * The AP is presumed gone — either `onNetworkLost` chased it past
     * `SOFTAP_REJOIN_MAX`, the status poll missed
     * `SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES` in a row, or the health
     * verify failed. Ask the device back onto BLE while the route may still
     * exist (see FALLBACK EDGE in the header), move the device off `wifi_ap`
     * (this effect's own cleanup, triggered by the resulting `isSoftAp` flip,
     * releases the binding), then nudge a BLE reconnect so
     * `useDeviceBleSession` picks the session back up on its own.
     */
    const fallBackToBle = (trigger: string, failStep?: ConnectionSwitchStep): void => {
      if (cancelled) {
        return;
      }
      // A Bluetooth switch tearing the AP down lands here via racing listeners —
      // that teardown is expected and `switchToBluetooth` owns the outcome.
      if (bluetoothSwitchInFlight()) {
        return;
      }
      console.warn('useSoftApJoin: SoftAP appears to be gone, falling back to BLE', {
        deviceId,
        trigger,
      });
      stopStatusPoll();

      const finish = (): void => {
        // Mirror the patch below into the ref eagerly, exactly as
        // `setJoinState` does — readers (the user-retry handler) must not see
        // a stale 'joined' between this update and the next render.
        apJoinStateRef.current = undefined;
        // NOT silent (exclusive-energy-modes): losing the AP is either a failed
        // Wi-Fi switch or the hotspot idle timeout ending Wi-Fi mode on its own. Both
        // must be surfaced — `connectionSwitch: failed(high)` drives the Settings
        // dialog (Android: Retry hotspot / Use home Wi-Fi) or inline error,
        // which doubles as the "offer to switch back" affordance.
        updateDevice(deviceId, {
          ...softApLostUpdate(),
          // Fail on whichever row the modal is showing — the AP can vanish while
          // we are still joining it or after, once the poll gives up. Callers
          // that know better than the marker (the health verify) name their row.
          ...connectionSwitchFailedUpdate(
            'wifi_direct',
            failStep ?? connectionSwitchNow()?.step ?? 'joining',
          ),
        });

        // The nudge deliberately ignores `cancelled`: the updateDevice above
        // flips `isSoftAp`, which reruns the effect and cancels THIS closure
        // before the first delay elapses — a `cancelled` guard here made the
        // nudge dead code in the app (it only ever ran under test mocks). The
        // loop instead stops when the device row is gone or a connect lands.
        void (async () => {
          for (let attempt = 1; attempt <= ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS; attempt += 1) {
            await sleep(SOFTAP_BLE_RECONNECT_DELAY_MS);
            const current = deviceRef.current;
            if (!current) {
              return;
            }
            try {
              // Forced onto BLE with the U8 boot probe off — the AP that just
              // vanished is exactly the HTTP surface it would otherwise adopt
              // as Wi-Fi.
              await connectDevice(current, {
                updateDevice,
                via: 'ble',
                skipBootProbe: true,
              });
              return;
            } catch (err: unknown) {
              console.warn('useSoftApJoin: BLE reconnect nudge failed', {
                deviceId,
                attempt,
                err,
              });
            }
          }
        })();
      };

      // While the binding may still route (an unproven link is not a dead
      // link), ask the device to restore BLE BEFORE the unbind — this is the
      // only moment the request can possibly reach it, and it converts a
      // 160 s AP-idle strand into a ~2 s recovery whenever the link answers.
      // Best-effort by design: a dead link just times out and the fallback
      // proceeds unchanged.
      const bindingMayStillRoute =
        trigger === 'health-verify-failed' || trigger === 'status-poll-exhausted';
      if (bindingMayStillRoute) {
        void postBluetooth(`http://${deviceIp}`, {
          timeoutMs: SOFTAP_FALLBACK_TRANSPORT_POST_TIMEOUT_MS,
          retryDelaysMs: [],
        })
          .catch((err: unknown) => {
            console.warn('useSoftApJoin: pre-release POST /bluetooth did not land', {
              deviceId,
              err,
            });
          })
          .then(() => {
            finish();
          });
        return;
      }
      finish();
    };

    const pollStatusOnce = (): void => {
      void fetchStatus(`http://${deviceIp}`, {
        timeoutMs: SOFTAP_STATUS_POLL_TIMEOUT_MS,
        retryDelaysMs: [],
      })
        .then((status) => {
          if (cancelled) {
            return;
          }
          statusPollFailures = 0;
          // Coexistence window: the AP keeps answering `/status` as `wifi_ap`
          // until the BLE link is confirmed. A poll landing mid-switch must
          // not re-assert the transport the user is leaving.
          if (bluetoothSwitchInFlight()) {
            return;
          }
          updateDevice(deviceId, statusSyncUpdate(status));
        })
        .catch((err: unknown) => {
          if (cancelled) {
            return;
          }
          // Expected silence during a Wi-Fi→Bluetooth switch: `POST /bluetooth` was
          // accepted and the HTTP surface goes away once BLE is confirmed. Do not
          // count it toward the AP-lost verdict — `switchToBluetooth` owns this.
          if (bluetoothSwitchInFlight()) {
            return;
          }
          statusPollFailures += 1;
          console.warn('useSoftApJoin: status poll failed', {
            deviceId,
            statusPollFailures,
            err,
          });
          if (statusPollFailures >= SOFTAP_STATUS_POLL_MAX_CONSECUTIVE_FAILURES) {
            fallBackToBle('status-poll-exhausted');
          }
        });
    };

    const startStatusPoll = (): void => {
      if (statusPollTimer !== null || cancelled) {
        return;
      }
      statusPollFailures = 0;
      statusPollTimer = setInterval(pollStatusOnce, SOFTAP_STATUS_POLL_INTERVAL_MS);
    };

    // Foreground-gated: see the header's STATUS POLL LIFETIME note. Called
    // from `setJoinState` (on entering/leaving 'joined') and from the
    // AppState listener (on foreground/background), so either edge alone is
    // enough to start or stop the poll correctly.
    const maybeStartStatusPoll = (): void => {
      // `healthVerified` keeps the poll off a link the verify has not proven
      // yet — otherwise the first poll tick races the health probe on the
      // same fragile just-bound route and its miss counts toward the AP-lost
      // verdict before the link ever had a chance.
      if (
        apJoinStateRef.current === 'joined' &&
        healthVerified &&
        AppState.currentState === 'active'
      ) {
        startStatusPoll();
      }
    };

    const setJoinState = (state: ApJoinState): void => {
      if (cancelled) {
        return;
      }
      apJoinStateRef.current = state;
      // Mirror the join onto the switch's progress row while a Wi-Fi switch is
      // in flight — this hook owns the middle of that flow, and without the
      // mirror the modal's list would sit still through the join and the
      // health probe. `manual` / `unsupported` are left alone: the modal reads
      // `apJoinState` directly to swap in the manual-join instructions.
      const sw = connectionSwitchNow();
      const mirrorsStep =
        sw?.state === 'switching' &&
        sw.target === 'wifi_direct' &&
        (state === 'joining' || state === 'rejoining' || state === 'joined');
      updateDevice(deviceId, {
        apJoinState: state,
        ...(mirrorsStep
          ? {
              connectionSwitch: {
                target: 'wifi_direct' as const,
                state: 'switching' as const,
                step: state === 'joined' ? ('verifying' as const) : ('joining' as const),
              },
            }
          : {}),
      });
      if (state === 'joined') {
        maybeStartStatusPoll();
      } else {
        stopStatusPoll();
      }
    };

    /**
     * `/health` is required even after a clean `onAvailable`: the process
     * binding proves the ROUTE exists, not that the ESP32 finished its HTTP
     * bring-up or that DHCP landed.
     *
     * The budget is the whole point of the split: `joined` gets the short one
     * (nothing left to wait for but the device), everything else gets the long
     * one, because the human still has to walk to OS settings.
     */
    const probeHealth = async (joined: boolean): Promise<void> => {
      const retryHooks = {
        ...httpRetryDeviceHooks(deviceId, updateDevice),
        timeoutsMs: joined ? SOFTAP_JOINED_HEALTH_TIMEOUTS_MS : SOFTAP_HEALTH_TIMEOUTS_MS,
        retryDelaysMs: joined
          ? SOFTAP_JOINED_HEALTH_RETRY_DELAYS_MS
          : SOFTAP_HEALTH_RETRY_DELAYS_MS,
        // Joined path only: pad the instant no-route rejects DHCP causes on a
        // just-bound specifier network, so the budget spans real wall clock.
        // The manual path already spans ~55 s through its delay table.
        ...(joined ? { attemptFloorMs: SOFTAP_JOINED_HEALTH_ATTEMPT_FLOOR_MS } : {}),
      };
      const baseUrl = `http://${deviceIp}`;
      const ok = await fetchHealth(baseUrl, retryHooks);
      if (cancelled) {
        return;
      }
      if (!ok) {
        console.warn('useSoftApJoin: GET /health failed', { deviceIp, joined });
        const sw = connectionSwitchNow();
        if (sw?.state === 'switching' && sw.target === 'wifi_direct') {
          // A FAILED SWITCH GOES ALL THE WAY BACK. The health probe is the
          // verify leg, so reaching here means the new link could not be
          // proven — and leaving the device painted as joined to an AP that
          // will not answer strands it: `connectionMode` still says Bluetooth
          // while every field around it says Wi-Fi, and no link is live at all.
          // `fallBackToBle` is the same revert the AP-lost path takes: drop the
          // Wi-Fi paint, surface the failure, and nudge BLE back up so the
          // device ends in the mode it started in.
          fallBackToBle('health-verify-failed', 'verifying');
          return;
        }
        // Outside a switch this is steady-state Wi-Fi mode losing reachability.
        // There is no previous mode to return to, so it stays a reachability
        // error and the AP lifetime machinery owns what happens next.
        updateDevice(deviceId, wifiReachabilityErrorUpdate());
        return;
      }
      // Proven reachable over the AP ⇒ the device IS in Wi-Fi mode: flip the
      // mode, clear any in-flight `connectionSwitch` (this resolves the SoftAP
      // path of `switchToWifi` AND the manual hotspot flow), and drop the
      // stale BLE-connected paint (exclusivity invariant).
      //
      // A proven link also resets the re-join budget: `SOFTAP_REJOIN_MAX`
      // bounds CONSECUTIVE failures, not lifetime flaps — a consent dialog, a
      // notification shade and one screen-off must not add up to a fallback.
      if (joined) {
        rejoins = 0;
        healthVerified = true;
      }
      updateDevice(deviceId, {
        ...connectedDeviceUpdate(deviceIp, 'ap'),
        ...connectionModeWifiUpdate('wifi_direct'),
      });
      maybeStartStatusPoll();
      try {
        const status = await fetchStatus(baseUrl, retryHooks);
        if (cancelled) {
          return;
        }
        updateDevice(deviceId, statusSyncUpdate(status));
      } catch (err: unknown) {
        // Health passed but /status did not — keep the association, paint red.
        console.warn('useSoftApJoin: GET /status failed after health', { deviceIp, err });
        updateDevice(deviceId, wifiReachabilityErrorUpdate());
      }
    };

    const runJoin = async (attemptState: 'joining' | 'rejoining'): Promise<void> => {
      if (cancelled || inFlight) {
        return;
      }
      inFlight = true;
      healthVerified = false;
      try {
        setJoinState(attemptState);

        // iOS/web, or Android < 29: there is no programmatic join at all, so go
        // straight to the manual instructions with the long health budget.
        if (!isLocalNetworkJoinSupported()) {
          setJoinState('unsupported');
          await probeHealth(false);
          return;
        }
        if (!(await ensureJoinPermission())) {
          if (cancelled) {
            return;
          }
          setJoinState('manual');
          await probeHealth(false);
          return;
        }

        const attemptJoin = () =>
          joinLocalNetwork({
            ssid: SOFTAP_SSID,
            password: SOFTAP_PASSWORD,
            timeoutMs: SOFTAP_JOIN_TIMEOUT_MS,
          });

        let outcome = await attemptJoin();
        if (cancelled) {
          return;
        }
        // `'unavailable'` covers BOTH an absent AP (the SoftAP's beacon missed
        // the scan the picker matched against — normal for a just-created AP)
        // AND a declined consent dialog, indistinguishable at the API level.
        // That is why the budget stays small: a genuine decline just re-declines
        // fast and still lands on `manual` well inside the health-probe wait,
        // while a real miss gets a couple of chances to catch the next scan.
        for (
          let attempt = 1;
          outcome.kind === 'unavailable' && attempt <= SOFTAP_JOIN_UNAVAILABLE_RETRIES;
          attempt += 1
        ) {
          console.warn('useSoftApJoin: AP not yet visible to the scan, retrying', {
            deviceId,
            attempt,
          });
          await sleep(SOFTAP_JOIN_UNAVAILABLE_RETRY_DELAY_MS);
          if (cancelled) {
            return;
          }
          outcome = await attemptJoin();
          if (cancelled) {
            return;
          }
        }
        if (outcome.kind === 'joined') {
          setJoinState('joined');
          await probeHealth(true);
          return;
        }
        // Declined dialog, absent AP (retry budget exhausted), Wi-Fi off, missing
        // permission, fault — the answer to all of them is the same manual
        // fallback, and it STILL probes health, because the user may join by
        // hand while we wait.
        console.warn('useSoftApJoin: automatic join did not succeed', {
          deviceId,
          outcome: outcome.kind,
        });
        setJoinState('manual');
        await probeHealth(false);
      } finally {
        inFlight = false;
        // A network-lost that landed mid-join was deferred, not dropped —
        // honour it now that the slot is free. Exactly one: `attemptRejoin`
        // sets the flag, this consumes it, and a further loss re-arms it.
        if (pendingRejoin && !cancelled) {
          pendingRejoin = false;
          attemptRejoin();
        }
      }
    };

    /**
     * Backgrounding the app is a DOCUMENTED teardown trigger for a specifier
     * network, so a re-join is the mitigation for deferring the foreground
     * service. A previously approved AP skips the consent dialog, which makes
     * this cheap enough to do eagerly.
     */
    const attemptRejoin = (): void => {
      if (cancelled) {
        return;
      }
      if (inFlight) {
        // Do not discard a loss reported mid-join (a flapping AP does exactly
        // this): defer one re-join to `runJoin`'s finally instead. The old
        // bare return here was why a flap during the 20–55 s join/probe window
        // ended the session with no retry at all.
        pendingRejoin = true;
        return;
      }
      // The AP disappearing during a Wi-Fi→Bluetooth switch is the expected teardown
      // — chasing it would rejoin a network the device is deliberately
      // dropping. `switchToBluetooth` owns the outcome.
      if (bluetoothSwitchInFlight()) {
        return;
      }
      if (rejoins >= SOFTAP_REJOIN_MAX) {
        // Unlike a FIRST join's decline/timeout (which still falls to
        // 'manual' — BLE is guaranteed up at that point, so a human really can
        // join by hand), this is a re-join after having already been 'joined'.
        // BLE may already be torn down by now (connection model), so 'manual'
        // would strand the user on a banner for an AP that is most likely
        // already gone — fall back toward BLE instead.
        fallBackToBle('rejoin-exhausted');
        return;
      }
      rejoins += 1;
      void runJoin('rejoining');
    };

    void runJoin('joining');

    // A human asking again resets the budget — the bound is there to stop the
    // app spinning on a gone AP, not to stop the user retrying.
    rejoinRequests.set(deviceId, () => {
      rejoins = 0;
      // Already joined and still bound ⇒ the network WORKS; a full re-join
      // would tear it down first (`joinLocalNetwork` releases before it
      // re-requests). Re-verify over the existing binding instead.
      if (apJoinStateRef.current === 'joined' && joinedSsid() !== null) {
        void probeHealth(true);
        return;
      }
      void runJoin('joining');
    });

    const lostSub = addNetworkLostListener(attemptRejoin);

    const appStateSub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next !== 'active') {
        stopStatusPoll();
        return;
      }
      maybeStartStatusPoll();
      const state = apJoinStateRef.current;
      if (state !== 'joined' && state !== 'rejoining') {
        return;
      }
      // Still bound — `onNetworkLost` never fired, so there is nothing to redo.
      if (joinedSsid() !== null) {
        return;
      }
      attemptRejoin();
    });

    return () => {
      cancelled = true;
      stopStatusPoll();
      rejoinRequests.delete(deviceId);
      lostSub.remove();
      appStateSub.remove();
      // Transport left wifi_ap, the AP was declared gone, or this session
      // unmounted. Unbind last: see the teardown-ordering note in the header.
      // (BLE dropping alone no longer reaches this cleanup — see BLE IS NOT A
      // GATE above; `currentTransport` leaving `wifi_ap` is what does.)
      void releaseLocalNetwork();
    };
  }, [deviceId, deviceIp, isSoftAp, updateDevice]);
}
