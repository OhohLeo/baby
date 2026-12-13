import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import * as ble from '@/services/ble';
import { BLE_HEARTBEAT_INTERVAL_MS, BLE_PAYLOAD_TOKENS } from '@/constants/ble';
import type { Device } from '@/types/device';
import { clearedProvisionedState } from '@/utils/wifi-provisioning';
import { useStatusEffectDeps } from '@/hooks/use-status-effect-deps';
import { isWifiMode } from '@/utils/device-helpers';
import { handleStatusToken } from '@/utils/status-effects';
import { currentClockPayload } from '@/utils/clock';

type UpdateDevice = (deviceId: string, updates: Partial<Device>) => void;

/**
 * BLE session lifecycle for one device: keep-alive heartbeat + sleep state
 * machine (feature.md §2). Active only while `device.btState === 'connected'`.
 *
 * Heartbeat: writes `PING` on a fixed cadence while the app is in the
 * foreground (`AppState === 'active'`). A missing `PONG` is not a state
 * transition; a transient `writePing` failure is `console.warn`'d and the
 * interval keeps ticking (feature.md §2 *Error-handling*).
 *
 * The session ends on any of three triggers, all funnelled through
 * `endSession`:
 *  - the `GOING_TO_SLEEP` Status token (primary — the device announces sleep);
 *  - the BLE disconnect event;
 *  - `writePing` rejecting with `BleLinkDeadError` (Web often surfaces a drop
 *    on the next PING before `gattserverdisconnected`).
 *
 * How the ending is *presented* depends on whether the link ever proved
 * itself. `GOING_TO_SLEEP` always means sleeping. A bare drop only means
 * sleeping if we saw the link carry traffic first — a Status token
 * (`LINK_READY`/`PONG`) or a `PING` write that landed. A drop with no such
 * evidence is a link that failed during bring-up, not a sleeping device: it
 * happens with a desktop central whose OS holds a stale bond, where the
 * peripheral tears the link down at the link layer (HCI 0x05) ~180 ms after
 * connect and is left wide awake and re-advertising. Painting Zzz there is a
 * lie, so it surfaces as `'error'` — which `DevicesList.handleSelect` already
 * treats as "tap to retry".
 *
 * Either way the transition clears `connected`/`paired` and best-effort tears
 * the local link down (`ble.disconnect` on a dead link is benign and clears
 * the local GATT cache); only the sleeping path records a NotificationCenter
 * entry and only it emits the STOP opcode, which needs a live link.
 *
 * A *user-initiated* disconnect stays `'disconnected'`: the effect cleanup
 * removes the subscriptions when `btState` leaves `'connected'`, and — should
 * the disconnect event beat React — `endSession` consults `btStateRef`
 * (updated every render) and no-ops unless the device is still `'connected'`.
 *
 * THE EXPECTED-TEARDOWN EXCEPTION (connection model)
 * The firmware FULLY TEARS BLE DOWN — advertising and central — on every Wi-Fi
 * bring-up, to save power. A `link-lost` while the device is in (or switching
 * to) a Wi-Fi mode is therefore that hand-off, not a fault or a sleep: the
 * Wi-Fi link is still up and serving HTTP. `endSession` treats this case
 * separately — BLE fields only, no `clearedProvisionedState()`, no
 * notification — so the Wi-Fi state is left completely alone. See
 * `expectingBleTeardownRef` below.
 */
export function useDeviceBleSession(device: Device | null, updateDevice: UpdateDevice): void {
  // Shared with the Wi-Fi event session so neither restates which stores an
  // event can touch — and memoised there, so it is stable in the deps below.
  const deps = useStatusEffectDeps();
  const { translate, pushNotification } = deps;

  const deviceId = device?.id ?? null;
  const btState = device?.btState ?? 'disconnected';
  // Read at token time (the subscription effect must not re-run per render):
  // is the app mid Wi-Fi → Bluetooth switch on this device? Synced in an effect
  // rather than during render — a token can only arrive after the commit that
  // set it, so the one-commit lag is immaterial.
  const bluetoothSwitchInFlight =
    device?.connectionSwitch?.target === 'bluetooth' &&
    device.connectionSwitch.state === 'switching';
  const bluetoothSwitchInFlightRef = useRef(false);
  useEffect(() => {
    bluetoothSwitchInFlightRef.current = bluetoothSwitchInFlight;
  }, [bluetoothSwitchInFlight]);
  // Exclusive connection model: the firmware fully tears BLE down on EVERY Wi-Fi
  // bring-up, so a BLE drop is EXPECTED whenever a Bluetooth→Wi-Fi switch is in
  // flight (`connectionSwitch` is the `expectingBleTeardown` flag) or Wi-Fi mode is
  // already established.
  const expectingBleTeardown =
    (device?.connectionMode != null && isWifiMode(device.connectionMode)) ||
    (device?.connectionSwitch?.state === 'switching' && isWifiMode(device.connectionSwitch.target));

  const btStateRef = useRef(btState);
  useEffect(() => {
    btStateRef.current = btState;
  }, [btState]);

  // Read inside the long-lived `disconnectSub`/status-token listeners without
  // making it an effect dependency — see the EXPECTED-TEARDOWN note above. It
  // is deliberately not a dependency of the session effect below either: a
  // connectionSwitch/connectionMode patch must not tear the BLE session
  // down/up on its own.
  const expectingBleTeardownRef = useRef(expectingBleTeardown);
  useEffect(() => {
    expectingBleTeardownRef.current = expectingBleTeardown;
  }, [expectingBleTeardown]);

  useEffect(() => {
    if (deviceId === null || btState !== 'connected') {
      return;
    }

    let removed = false;
    let handled = false;
    let interval: ReturnType<typeof setInterval> | null = null;
    // Evidence this link actually carried traffic. Until it does, a drop is a
    // failed connection rather than the device going to sleep.
    let linkProven = false;

    const stopTicking = (): void => {
      if (interval !== null) {
        clearInterval(interval);
        interval = null;
      }
    };

    const endSession = (reason: 'notice' | 'link-lost'): void => {
      // `handled` makes the transition a singleton for the session (a second
      // `GOING_TO_SLEEP` racing the re-render is a no-op); the ref check keeps
      // a user-initiated disconnect labeled 'disconnected'.
      if (removed || handled || btStateRef.current !== 'connected') {
        return;
      }
      handled = true;
      stopTicking();

      // See the EXPECTED-TEARDOWN note in the header: this is the connection
      // model's expected BLE teardown, not a fault. Only the BLE-side fields
      // move — no `clearedProvisionedState()`, no notification — so the Wi-Fi
      // paint survives the hand-off.
      if (reason === 'link-lost' && expectingBleTeardownRef.current) {
        updateDevice(deviceId, { btState: 'disconnected', connected: false, paired: false });
        console.info('useDeviceBleSession: BLE torn down after Wi-Fi hand-off (expected)', {
          deviceId,
        });
        return;
      }

      const sleeping = reason === 'notice' || linkProven;
      // Firmware tears down Wi-Fi/HTTP/mDNS on BLE disconnect and on deep
      // sleep — drop stale ip / wifiState / currentTransport so icons and
      // Settings gating match the radio.
      updateDevice(deviceId, {
        btState: sleeping ? 'sleeping' : 'error',
        connected: false,
        paired: false,
        ...clearedProvisionedState(),
      });
      if (sleeping) {
        pushNotification('sleeping', translate('sleep.notification'));
      } else {
        // Deliberately not a NotificationCenter entry: a central that keeps
        // failing to bring the link up retries in a tight loop and would bury
        // the panel. The red tile is the signal; this is for the console.
        console.warn('useDeviceBleSession: link dropped before it carried traffic', { deviceId });
      }
      void (async () => {
        if (reason === 'notice') {
          // The device flushes for 200 ms after GOING_TO_SLEEP before tearing
          // the radio down, so a best-effort STOP can still reach the air.
          // Pointless when the link is already reported dead.
          try {
            await ble.stopLogStreaming(deviceId);
          } catch {
            // best-effort
          }
        }
        try {
          await ble.disconnect(deviceId);
        } catch {
          // best-effort
        }
      })();
    };

    const tick = (): void => {
      ble
        .writePing(deviceId)
        .then(() => {
          // A PING that landed proves the link works even if no Status
          // notification ever arrived (e.g. the CCCD subscribe was refused).
          linkProven = true;
        })
        .catch((err: unknown) => {
          if (err instanceof ble.BleLinkDeadError) {
            console.warn('useDeviceBleSession: link dead on writePing, ending session', {
              deviceId,
              err,
            });
            endSession('link-lost');
            return;
          }
          console.warn('useDeviceBleSession: writePing failed', { deviceId, err });
        });
    };

    const startTicking = (): void => {
      if (interval !== null || handled) {
        return;
      }
      interval = setInterval(tick, BLE_HEARTBEAT_INTERVAL_MS);
    };

    // Start immediately only when the app is already in the foreground; the
    // AppState listener handles transitions out of and back into 'active'.
    if (AppState.currentState === 'active') {
      startTicking();
    }
    const appStateSub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'active') {
        startTicking();
      } else {
        stopTicking();
      }
    });

    // One Status subscription does both jobs: `GOING_TO_SLEEP` ends the
    // session, and any other well-known token is proof the link carries
    // traffic (`LINK_READY` follows our CCCD subscribe, `PONG` answers a PING).
    // v2 also parses TRANSPORT: into Device fields.
    const statusSub = ble.subscribeStatusTokens(deviceId, (token) => {
      if (token === BLE_PAYLOAD_TOKENS.GOING_TO_SLEEP) {
        endSession('notice');
        return;
      }
      linkProven = true;

      // Shared with the Wi-Fi event session — see utils/status-effects. Both
      // transports carry the same token vocabulary, so they must not each own a
      // copy of what a token MEANS.
      handleStatusToken(token, {
        deviceId,
        deviceShort: device?.short,
        bluetoothSwitchInFlight: bluetoothSwitchInFlightRef.current,
        ...deps,
        updateDevice,
      });
    });
    const disconnectSub = ble.subscribeDisconnect(deviceId, () => {
      endSession('link-lost');
    });

    // Once the Status subscribe is in place: ask for the current transport
    // (non-mutating STATUS), THEN hand the device the phone's clock
    // (SET_CLOCK:, contract: on every BLE connection, after the subscribe).
    //
    // Chained, never side by side: Web Bluetooth has no write queue and Chrome
    // rejects a second `writeValueWithResponse` on the Command characteristic
    // while one is pending ("GATT operation already in progress"). Each write
    // failing is warned and does not stop the next step or the session.
    //
    // Fire-and-forget: nothing awaits the `CLOCK:` echo, which arrives through
    // `handleStatusToken` like any reply, so capture, scan and provisioning
    // are never delayed. A lost set is not retried; the next connection sets
    // the time again. Never the HTTP route here: Wi-Fi TCP starves under BLE.
    const setClock = (): Promise<void> => {
      // The session may have ended while STATUS was in flight.
      if (removed || handled) return Promise.resolve();
      const payload = currentClockPayload();
      if (payload === null) {
        console.warn('useDeviceBleSession: phone clock out of range, not setting device clock', {
          deviceId,
        });
        return Promise.resolve();
      }
      return ble.setClock(deviceId, payload.utc, payload.utc_offset);
    };
    void statusSub.ready
      .then(() => ble.queryStatus(deviceId))
      .catch((err: unknown) => {
        console.warn('useDeviceBleSession: status subscribe or queryStatus failed', {
          deviceId,
          err,
        });
      })
      .then(setClock)
      .catch((err: unknown) => {
        console.warn('useDeviceBleSession: setClock failed', { deviceId, err });
      });

    return () => {
      removed = true;
      stopTicking();
      appStateSub.remove();
      statusSub.remove();
      disconnectSub.remove();
    };
  }, [deviceId, btState, updateDevice, deps, pushNotification, translate, device?.short]);

  // The former HTTP `fetchStatus` sync effect is deliberately GONE
  // (exclusive-energy-modes): a BLE session never coexists with a reachable
  // HTTP surface any more — while BLE is up the device's HTTP server is down
  // by contract. Wi-Fi-mode status freshness is owned by the switch-confirm
  // probes.
}
