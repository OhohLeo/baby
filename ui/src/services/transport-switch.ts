import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  SOFTAP_BLE_RECONNECT_DELAY_MS,
  WIFI_CONNECT_TIMEOUT_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import { postBluetooth, postSleep, type TransportSwitchOutcome } from '@/services/http';
import type { Device, DevicePatch, ConnectionMode, ConnectionSwitchStep } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';
import {
  connectedDeviceUpdate,
  connectionSwitchFailedUpdate,
  softApLostUpdate,
} from '@/utils/wifi-provisioning';

type UpdateDevice = (deviceId: string, updates: DevicePatch) => void;

export type SwitchOptions = {
  updateDevice: UpdateDevice;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Open (or re-open) the switch: the marker's presence is what puts the
 * connection modal on screen, and every attempt starts on the write step.
 */
function markSwitching(updateDevice: UpdateDevice, deviceId: string, target: ConnectionMode): void {
  updateDevice(deviceId, { connectionSwitch: { target, state: 'switching', step: 'requesting' } });
}

/**
 * Advance the progress list. Every leg of every path reports through here, so
 * the modal never has to infer where it is from the surrounding Device fields.
 *
 * FUNCTIONAL on purpose: this races the device's own `SWITCH_FAILED:` notify,
 * which arrives on the BLE Status characteristic and can land BEFORE the write
 * that triggered it has even resolved. A plain patch would overwrite that
 * failure with `state: 'switching'` and leave the modal spinning on a switch
 * the device has already refused.
 */
function markStep(
  updateDevice: UpdateDevice,
  deviceId: string,
  target: ConnectionMode,
  step: ConnectionSwitchStep,
): void {
  updateDevice(deviceId, (current) =>
    current.connectionSwitch?.state === 'failed'
      ? {}
      : { connectionSwitch: { target, state: 'switching', step } },
  );
}

function markFailed(
  updateDevice: UpdateDevice,
  deviceId: string,
  target: ConnectionMode,
  step: ConnectionSwitchStep,
): void {
  updateDevice(deviceId, connectionSwitchFailedUpdate(target, step));
}

/**
 * Guard shared by both Wi-Fi entry points: they are BLE writes, so without a
 * live link there is nothing to switch. The picker's `canEdit` gate should
 * prevent this — fail closed rather than trust it.
 *
 * Returns `true` when the caller may proceed. On refusal the switch is already
 * marked failed, so a failed switch is never silent even on this path.
 */
function beginWifiSwitch(
  device: Device,
  updateDevice: UpdateDevice,
  target: ConnectionMode,
): boolean {
  markSwitching(updateDevice, device.id, target);
  if (device.btState !== 'connected') {
    markFailed(updateDevice, device.id, target, 'requesting');
    return false;
  }
  return true;
}

/**
 * Bluetooth → Wi-Fi (device hotspot). Pure orchestration (no React); failures
 * ALWAYS land as `connectionSwitch: {target, state:'failed'}` so the Settings
 * surface can offer the remaining choices — a failed switch is never silent and
 * the device reverts per the switch contract.
 *
 * Writes `START_AP` over BLE and waits for `WIFI_READY:<ip>`; the
 * always-mounted `useSoftApJoin` machinery then performs the in-app join +
 * reachability verify and OWNS the resolution (it flips the mode on proven
 * health, or marks the switch failed). The BLE teardown that follows a
 * successful Wi-Fi bring-up is EXPECTED — the `connectionSwitch` field itself is
 * the `expectingBleTeardown` flag the session hook reads.
 *
 * Only reachable where the app can join a hotspot itself
 * (`isLocalNetworkJoinSupported()`); the picker hides this mode elsewhere. That
 * predicate used to live here, silently choosing between the two paths — it is
 * now the user's choice, and this function performs exactly the one asked for.
 */
export async function switchToWifiDirect(device: Device, options: SwitchOptions): Promise<void> {
  const { updateDevice } = options;
  if (!beginWifiSwitch(device, updateDevice, 'wifi_direct')) {
    return;
  }
  await runWifiDirectSwitch(device, updateDevice);
}

async function runWifiDirectSwitch(device: Device, updateDevice: UpdateDevice): Promise<void> {
  // Subscribe BEFORE the write and await `.ready` — the documented CCCD race:
  // a notify can otherwise slip past an unsubscribed characteristic.
  const ip = await new Promise<string | null>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sub = ble.subscribeWifiProvisioning(device.id, {
      onNetworks: () => {
        // Not part of this flow — ignore.
      },
      onReady: (readyIp) => done(readyIp),
      onFailed: () => done(null),
    });
    function done(value: string | null): void {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      sub.remove();
      resolve(value);
    }
    timer = setTimeout(() => done(null), WIFI_CONNECT_TIMEOUT_MS);
    void sub.ready
      .then(() => ble.startAccessPoint(device.id))
      // The write landed; from here we are waiting on the device's radio, not
      // on ourselves.
      .then(() => markStep(updateDevice, device.id, 'wifi_direct', 'bringUp'))
      .catch(() => {
        done(null);
      });
  });

  if (ip === null) {
    markFailed(updateDevice, device.id, 'wifi_direct', 'bringUp');
    return;
  }
  // `ip` + `currentTransport:'wifi_ap'` arm `useSoftApJoin`, which performs
  // the join + verify and resolves the switch (connectionModeWifiUpdate on proven
  // health, connectionSwitch 'failed' on join/health failure). The subsequent BLE
  // drop is expected — connectionSwitch is still {target:'wifi_direct', 'switching'}.
  // Handing the step over in the SAME patch keeps the modal's list moving
  // across the ownership boundary rather than stalling on `bringUp` until the
  // hook's first write.
  updateDevice(device.id, {
    ...connectedDeviceUpdate(ip, 'ap'),
    connectionSwitch: { target: 'wifi_direct', state: 'switching', step: 'joining' },
  });
}

/**
 * Bluetooth → Wi-Fi (household network) — a full provisioning run.
 *
 * NO `SWITCH:wifi` WRITE. That opcode meant "rejoin the network you already
 * know", and the device no longer knows one: credentials are never stored, so
 * every join needs an SSID and a password supplied at the time. The firmware
 * refuses `SWITCH:wifi` outright for the same reason.
 *
 * So this opens the switch and hands straight over to the scan-and-pick flow —
 * `ConnectionModal` renders `WifiManualForm` for a `wifi_network` target, which
 * scans on mount, lets the user choose a network, and writes
 * `CONNECT:<ssid>:<password>`. That form already owns the rest: `WIFI_READY:`,
 * the health check, and the final `connectionModeWifiUpdate('wifi_network')`.
 *
 * This used to be a one-write, one-confirm operation, and the scan-and-pick form
 * was only reachable by letting it FAIL first — which meant the ordinary way to
 * join a network was to watch the app report an error. The steps it now walks
 * (`scanning` → `selecting` → `requesting` → `bringUp` → `verifying`) are the
 * `MANUAL_STEPS` list that already existed for exactly this path.
 */
export async function switchToWifiNetwork(device: Device, options: SwitchOptions): Promise<void> {
  const { updateDevice } = options;
  if (!beginWifiSwitch(device, updateDevice, 'wifi_network')) {
    return;
  }
  // Straight to `scanning`: the form's mount effect is what writes SCAN_WIFI, so
  // there is no request of our own to narrate first.
  markStep(updateDevice, device.id, 'wifi_network', 'scanning');
  return Promise.resolve();
}

/**
 * Wi-Fi → Bluetooth: `POST /bluetooth`, then a bounded BLE reconnect. The
 * firmware KEEPS Wi-Fi up and advertises BLE beside it (coexistence window,
 * ≤30 s); our GATT connect + Status subscribe is what confirms the switch —
 * the device answers `LINK_READY` then `TRANSPORT:ble` on the new link and
 * only then drops the Wi-Fi surface. If we never subscribe in time it drops
 * BLE again and stays on Wi-Fi: a failed switch leaves the device exactly
 * where it was. `useSoftApJoin`'s status poll is gated off (both the
 * still-answering and the gone-away phases) while
 * `connectionSwitch.target === 'bluetooth'`. Rejected (409 busy / 400) and
 * failed (503) outcomes surface as `connectionSwitch: failed`.
 */
export async function switchToBluetooth(
  device: Device,
  options: { updateDevice: UpdateDevice },
): Promise<void> {
  const { updateDevice } = options;

  // BLE is already the live link — there is nothing to switch, only a mode to
  // record. Falling through would POST to `device.ip`, which is undefined for a
  // device that never had Wi-Fi (and is cleared when one sleeps), so the
  // request fails and the picker reports a switch failure for a link that is
  // working. Mirrors switchToOff's "BLE first when it is live" ordering.
  if (device.btState === 'connected') {
    updateDevice(device.id, { connectionMode: 'bluetooth', connectionSwitch: undefined });
    return;
  }

  markSwitching(updateDevice, device.id, 'bluetooth');

  const baseUrl = device.ip ? `http://${device.ip}` : undefined;
  let outcome: TransportSwitchOutcome;
  try {
    outcome = await postBluetooth(baseUrl);
  } catch {
    markFailed(updateDevice, device.id, 'bluetooth', 'requesting');
    return;
  }
  if (outcome.kind === 'rejected' || outcome.kind === 'failed') {
    markFailed(updateDevice, device.id, 'bluetooth', 'requesting');
    return;
  }

  // Accepted ('switching') — or a no-op 'active' answer, which per contract
  // means BLE is already the active transport; either way the path forward is
  // the same BLE reconnect. Forced onto the BLE channel (the live Device still
  // says 'wifi' until the pair proves the switch) with the U8 boot probe off
  // (adopting the old HTTP surface as Wi-Fi would fight this switch).
  //
  // The device is re-advertising and we are chasing it: one `bringUp` row
  // covers the wait, and the reconnect attempts themselves are the verify.
  markStep(updateDevice, device.id, 'bluetooth', 'bringUp');
  for (let attempt = 0; attempt < ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS; attempt += 1) {
    await sleep(SOFTAP_BLE_RECONNECT_DELAY_MS);
    markStep(updateDevice, device.id, 'bluetooth', 'verifying');
    try {
      await connectDevice(device, { updateDevice, via: 'ble', skipBootProbe: true });
      // Paired: the session's CCCD subscribe is what the firmware takes as
      // the confirmation — `LINK_READY` / `TRANSPORT:ble` follow on this link
      // and the Wi-Fi surface goes away after them. Clear the Wi-Fi paint in
      // the same patch the mode flips in.
      updateDevice(device.id, { ...softApLostUpdate(), connectionSwitch: undefined });
      return;
    } catch {
      // Advertising may not be up yet — bounded retry. Back to the wait row so
      // the list does not sit on `verifying` through the whole sleep.
      markStep(updateDevice, device.id, 'bluetooth', 'bringUp');
    }
  }
  // Out of attempts: the firmware's bounded wait expires and it reverts to
  // Wi-Fi (re-reports TRANSPORT:wifi_*); the app stays on Wi-Fi and surfaces it.
  markFailed(updateDevice, device.id, 'bluetooth', 'verifying');
}

/**
 * → No connection: ask the device to enter deep sleep, over whichever radio is
 * currently live. This is the affordance `ble-heartbeat-deep-sleep-status`
 * deliberately deferred — `ble.writeSleep` has existed since then with no
 * caller but its own unit test.
 *
 * BLE: write `SLEEP`; the device answers `GOING_TO_SLEEP` and
 * `useDeviceBleSession` already owns everything that follows (flips `btState`
 * to `'sleeping'`, records the notification, tears the local link down). There
 * is nothing new to observe here.
 *
 * Wi-Fi: `POST /sleep` — HTTP parity for the same opcode, which is what makes
 * this reachable without first walking the device back to Bluetooth. The
 * connection dying immediately afterwards is the expected teardown, not a
 * failure; `postSleep` settles on the 200 before the socket closes.
 *
 * NO `connectionSwitch` MARKER ON THE HAPPY PATH. Sleeping is a single
 * round-trip with no legs to narrate, and the marker's presence is precisely
 * what puts `ConnectionModal` on screen — creating one would flash a progress
 * dialog with nothing to report. Only the failure needs it, so a refusal is
 * still never silent.
 */
export async function switchToOff(device: Device, options: SwitchOptions): Promise<void> {
  const { updateDevice } = options;

  // BLE first when it is live: it is the cheaper round trip, and on a
  // Bluetooth-mode device the HTTP surface does not exist at all.
  if (device.btState === 'connected') {
    try {
      await ble.writeSleep(device.id);
    } catch {
      markFailed(updateDevice, device.id, 'off', 'requesting');
      return;
    }
    // `GOING_TO_SLEEP` drives btState/notification; this only records the mode.
    updateDevice(device.id, { connectionMode: 'off', connectionSwitch: undefined });
    return;
  }

  const baseUrl = device.ip ? `http://${device.ip}` : undefined;
  let accepted: boolean;
  try {
    accepted = await postSleep(baseUrl);
  } catch {
    markFailed(updateDevice, device.id, 'off', 'requesting');
    return;
  }
  if (!accepted) {
    // The device refused (contract's 500 — e.g. a USB host holds the card).
    // It stays awake and on its current mode.
    markFailed(updateDevice, device.id, 'off', 'requesting');
    return;
  }
  // No `GOING_TO_SLEEP` on this path — BLE is down by construction — so the
  // Wi-Fi paint has to be cleared here rather than by the session hook.
  updateDevice(device.id, {
    connectionMode: 'off',
    connectionSwitch: undefined,
    connected: false,
    wifiState: 'disconnected',
    btState: 'sleeping',
    currentTransport: 'idle',
    ip: undefined,
    httpRetrying: false,
    apJoinState: undefined,
  });
}
