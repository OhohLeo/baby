import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
  ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
  SOFTAP_BLE_RECONNECT_DELAY_MS,
  WIFI_CONNECT_TIMEOUT_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import {
  fetchStatus,
  postSleep,
  postTransport,
  type TransportSwitchOutcome,
} from '@/services/http';
import type { Device, DevicePatch, ConnectionMode, ConnectionSwitchStep } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';
import {
  adoptedAsWifiUpdate,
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
 * Bluetooth → Wi-Fi (household network). `SWITCH:wifi` over BLE using the
 * device's stored credentials, then a bounded confirm against the default
 * `baby.local` base via `GET /status`. Available on every platform — nothing
 * here asks this phone to join anything.
 */
export async function switchToWifiNetwork(device: Device, options: SwitchOptions): Promise<void> {
  const { updateDevice } = options;
  if (!beginWifiSwitch(device, updateDevice, 'wifi_network')) {
    return;
  }
  await runWifiNetworkSwitch(device, updateDevice);
}

async function runWifiNetworkSwitch(device: Device, updateDevice: UpdateDevice): Promise<void> {
  try {
    await ble.switchTransport(device.id, 'wifi');
  } catch {
    markFailed(updateDevice, device.id, 'wifi_network', 'requesting');
    return;
  }
  // The device now emits SWITCHING:wifi (mirrored by the session into
  // connectionSwitch), joins the stored home network, tears BLE down, and
  // registers mDNS. Bounded confirm over the default host (`baby.local`,
  // EXPO_PUBLIC_API_URL in e2e). A device-side SWITCH_FAILED:wifi (e.g. no
  // stored credentials) surfaces over BLE well before this budget expires;
  // marking failed again on exhaustion is idempotent.
  //
  // The device's own `SWITCHING:wifi` moves the list to `bringUp`; this confirm
  // is the verify leg. There is no separate wait to show between them — the
  // confirm IS how the app learns the bring-up finished.
  markStep(updateDevice, device.id, 'wifi_network', 'verifying');
  try {
    const status = await fetchStatus(undefined, {
      timeoutsMs: ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
      retryDelaysMs: ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
    });
    updateDevice(device.id, adoptedAsWifiUpdate(status));
  } catch {
    markFailed(updateDevice, device.id, 'wifi_network', 'verifying');
  }
}

/**
 * Wi-Fi → Bluetooth: `POST /transport {"transport":"ble"}`, then a bounded BLE
 * reconnect (the firmware re-advertises and waits ≤30 s for a central before
 * reverting to Wi-Fi). The HTTP surface going away after an accepted request
 * is the documented expected teardown — `useSoftApJoin`'s status poll is
 * gated off while `connectionSwitch.target === 'bluetooth'` so the silence is not read
 * as the AP dying. Rejected (409 busy / 400) and failed (503) outcomes leave
 * the device on Wi-Fi and surface as `connectionSwitch: failed`.
 */
export async function switchToBluetooth(
  device: Device,
  options: { updateDevice: UpdateDevice },
): Promise<void> {
  const { updateDevice } = options;
  markSwitching(updateDevice, device.id, 'bluetooth');

  const baseUrl = device.ip ? `http://${device.ip}` : undefined;
  let outcome: TransportSwitchOutcome;
  try {
    outcome = await postTransport('ble', baseUrl);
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
      // Paired: BLE is the live channel again (LINK_READY / TRANSPORT:ble
      // from the session confirm the steady state). Clear the Wi-Fi paint in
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
