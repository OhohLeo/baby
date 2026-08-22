import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  WIFI_CONNECT_TIMEOUT_MS,
  WIFI_TO_BLE_RECONNECT_DELAY_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import { startHotspot, stopHotspot } from '@/services/hotspot';
import {
  fetchHealth,
  postBluetooth,
  postSleep,
  type TransportSwitchOutcome,
} from '@/services/http';
import type { Device, DevicePatch, ConnectionMode, ConnectionSwitchStep } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';
import {
  connectedDeviceUpdate,
  connectionModeWifiUpdate,
  connectionSwitchFailedUpdate,
  wifiLostUpdate,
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
  reason?: 'permission' | 'wifi-off' | 'tethering-active',
): void {
  updateDevice(deviceId, connectionSwitchFailedUpdate(target, step, reason));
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
 * Bluetooth → Wi-Fi (phone hotspot). Pure orchestration (no React); failures
 * ALWAYS land as `connectionSwitch: {target, state:'failed'}` so the modal can
 * offer the remaining choices — a failed switch is never silent.
 *
 * THE APP IS THE ACCESS POINT HERE. It raises a local-only hotspot on this
 * phone, reads the credentials the framework generated for it, and forwards
 * them to the device over the still-live BLE link. The phone keeps its mobile
 * data throughout — it is the one hosting the network, so there is no
 * internet-less network for Android to reject and nothing to disable.
 *
 * The device answers `WIFI_READY:<ip>` over BLE *before* the firmware tears BLE
 * down, so the app learns the address the same way the household-network path
 * does. No in-app joining, no process binding, no rejoin budget.
 *
 * Only reachable where the phone can create a hotspot (`isHotspotSupported()`);
 * the picker hides this mode elsewhere.
 */
export async function switchToWifiHotspot(device: Device, options: SwitchOptions): Promise<void> {
  const { updateDevice } = options;
  if (!beginWifiSwitch(device, updateDevice, 'wifi_hotspot')) {
    return;
  }

  const hotspot = await startHotspot();

  // THE USER'S OWN HOTSPOT IS ALREADY RUNNING — and that is a better network
  // than the one we were about to create, because it shares real internet and
  // does not kick their other devices off. Android permits one hotspot at a
  // time, so we cannot add ours beside it, and we cannot read its credentials
  // either (`getWifiApConfiguration()` is privileged). But the DEVICE can see
  // it: hand over to the scan-and-pick flow with the mode unchanged, and the
  // user selects their own hotspot from the list the camera reports.
  //
  // Deliberately NOT a failure. Telling the user to turn their hotspot off so
  // the app can raise an internet-less one of its own is the wrong trade, and
  // asking them to is a dead end — no public API can turn it back on for them.
  if (hotspot.kind === 'tethering-active') {
    updateDevice(device.id, {
      connectionSwitch: {
        target: 'wifi_hotspot',
        state: 'switching',
        step: 'scanning',
        reason: 'tethering-active',
      },
    });
    return;
  }

  if (hotspot.kind !== 'started') {
    // Every refusal reason is distinct on purpose — the remedies differ, and
    // the modal states which one applies rather than "something went wrong".
    const reason =
      hotspot.kind === 'permission' || hotspot.kind === 'wifi-off' ? hotspot.kind : undefined;
    markFailed(updateDevice, device.id, 'wifi_hotspot', 'requesting', reason);
    return;
  }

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
      .then(() => ble.startHotspot(device.id, hotspot.ssid, hotspot.passphrase))
      // The write landed; from here we are waiting on the device's radio, not
      // on ourselves.
      .then(() => markStep(updateDevice, device.id, 'wifi_hotspot', 'bringUp'))
      .catch(() => {
        done(null);
      });
  });

  if (ip === null) {
    // Nothing joined the network, so leaving it up would drain the battery for
    // no one. Ordering is safe: there is no HTTP left to send.
    await stopHotspot();
    markFailed(updateDevice, device.id, 'wifi_hotspot', 'bringUp');
    return;
  }

  updateDevice(device.id, {
    ...connectedDeviceUpdate(ip, 'hotspot'),
    ssid: hotspot.ssid,
    connectionSwitch: { target: 'wifi_hotspot', state: 'switching', step: 'verifying' },
  });

  // The device says it associated; prove the app can actually reach it before
  // declaring the mode reached. This is the step the routing spike exercises —
  // an unbound socket has to find the device on the tether subnet rather than
  // leave over cellular.
  const healthy = await fetchHealth(`http://${ip}`);
  if (!healthy) {
    await stopHotspot();
    markFailed(updateDevice, device.id, 'wifi_hotspot', 'verifying');
    return;
  }

  updateDevice(device.id, connectionModeWifiUpdate('wifi_hotspot'));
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
 * where it was. Rejected (409 busy / 400) and failed (503) outcomes surface as
 * `connectionSwitch: failed`.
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
    await sleep(WIFI_TO_BLE_RECONNECT_DELAY_MS);
    markStep(updateDevice, device.id, 'bluetooth', 'verifying');
    try {
      await connectDevice(device, { updateDevice, via: 'ble', skipBootProbe: true });
      // Paired: the session's CCCD subscribe is what the firmware takes as
      // the confirmation — `LINK_READY` / `TRANSPORT:ble` follow on this link
      // and the Wi-Fi surface goes away after them. Clear the Wi-Fi paint in
      // the same patch the mode flips in.
      updateDevice(device.id, { ...wifiLostUpdate(), connectionSwitch: undefined });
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
  });
}
