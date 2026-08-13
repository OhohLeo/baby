import {
  ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS,
  ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
  ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
  SOFTAP_BLE_RECONNECT_DELAY_MS,
  WIFI_CONNECT_TIMEOUT_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import { fetchStatus, postTransport, type TransportSwitchOutcome } from '@/services/http';
import { isLocalNetworkJoinSupported } from '@/services/network-binding';
import type { Device, DevicePatch, EnergyMode, EnergySwitchStep } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';
import {
  adoptedAsHighUpdate,
  connectedDeviceUpdate,
  energySwitchFailedUpdate,
  softApLostUpdate,
} from '@/utils/wifi-provisioning';

type UpdateDevice = (deviceId: string, updates: DevicePatch) => void;

export type SwitchToHighOptions = {
  updateDevice: UpdateDevice;
  /**
   * Android-only SoftAP-priority path. Defaults to
   * `isLocalNetworkJoinSupported()` — which correctly forces web AND iOS
   * (and Android < API 29) onto the STA path. The Settings failure dialog
   * passes it explicitly (Retry hotspot → true, Use home Wi-Fi → false).
   */
  preferHotspot?: boolean;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Open (or re-open) the switch: the marker's presence is what puts the
 * connection modal on screen, and every attempt starts on the write step.
 */
function markSwitching(updateDevice: UpdateDevice, deviceId: string, target: EnergyMode): void {
  updateDevice(deviceId, { energySwitch: { target, state: 'switching', step: 'requesting' } });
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
  target: EnergyMode,
  step: EnergySwitchStep,
): void {
  updateDevice(deviceId, (current) =>
    current.energySwitch?.state === 'failed'
      ? {}
      : { energySwitch: { target, state: 'switching', step } },
  );
}

function markFailed(
  updateDevice: UpdateDevice,
  deviceId: string,
  target: EnergyMode,
  step: EnergySwitchStep,
): void {
  updateDevice(deviceId, energySwitchFailedUpdate(target, step));
}

/**
 * Low → High. Pure orchestration (no React); failures ALWAYS land as
 * `energySwitch: {target:'high', state:'failed'}` so the Settings surface
 * (Android hotspot dialog / inline error) can offer the choices — a failed
 * switch is never silent and the device reverts per the switch contract.
 *
 * SoftAP path: write `START_AP` over BLE and wait for `WIFI_READY:<ip>`; the
 * always-mounted `useSoftApJoin` machinery then performs the in-app join +
 * reachability verify and OWNS the resolution (it flips `energyMode:'high'`
 * on proven health, or marks the switch failed). STA path: `SWITCH:wifi`
 * over BLE (stored NVS credentials), then a bounded confirm against the
 * default `baby.local` base via `GET /status`. In both directions the BLE
 * teardown that follows a successful Wi-Fi bring-up is EXPECTED — the
 * `energySwitch` field itself is the `expectingBleTeardown` flag the session
 * hook reads.
 */
export async function switchToHigh(device: Device, options: SwitchToHighOptions): Promise<void> {
  const { updateDevice } = options;
  const preferHotspot = options.preferHotspot ?? isLocalNetworkJoinSupported();
  markSwitching(updateDevice, device.id, 'high');

  // Both entry points are BLE writes — without a live link there is nothing
  // to switch (the picker's canEdit gate should prevent this; fail closed).
  if (device.btState !== 'connected') {
    markFailed(updateDevice, device.id, 'high', 'requesting');
    return;
  }

  if (preferHotspot) {
    await switchToHighViaHotspot(device, updateDevice);
    return;
  }
  await switchToHighViaSta(device, updateDevice);
}

async function switchToHighViaHotspot(device: Device, updateDevice: UpdateDevice): Promise<void> {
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
      .then(() => markStep(updateDevice, device.id, 'high', 'bringUp'))
      .catch(() => {
        done(null);
      });
  });

  if (ip === null) {
    markFailed(updateDevice, device.id, 'high', 'bringUp');
    return;
  }
  // `ip` + `currentTransport:'wifi_ap'` arm `useSoftApJoin`, which performs
  // the join + verify and resolves the switch (energyModeHighUpdate on proven
  // health, energySwitch 'failed' on join/health failure). The subsequent BLE
  // drop is expected — energySwitch is still {target:'high', 'switching'}.
  // Handing the step over in the SAME patch keeps the modal's list moving
  // across the ownership boundary rather than stalling on `bringUp` until the
  // hook's first write.
  updateDevice(device.id, {
    ...connectedDeviceUpdate(ip, 'ap'),
    energySwitch: { target: 'high', state: 'switching', step: 'joining' },
  });
}

async function switchToHighViaSta(device: Device, updateDevice: UpdateDevice): Promise<void> {
  try {
    await ble.switchTransport(device.id, 'wifi');
  } catch {
    markFailed(updateDevice, device.id, 'high', 'requesting');
    return;
  }
  // The device now emits SWITCHING:wifi (mirrored by the session into
  // energySwitch), joins the stored home network, tears BLE down, and
  // registers mDNS. Bounded confirm over the default host (`baby.local`,
  // EXPO_PUBLIC_API_URL in e2e). A device-side SWITCH_FAILED:wifi (e.g. no
  // stored credentials) surfaces over BLE well before this budget expires;
  // marking failed again on exhaustion is idempotent.
  //
  // The device's own `SWITCHING:wifi` moves the list to `bringUp`; this confirm
  // is the verify leg. There is no separate wait to show between them — the
  // confirm IS how the app learns the bring-up finished.
  markStep(updateDevice, device.id, 'high', 'verifying');
  try {
    const status = await fetchStatus(undefined, {
      timeoutsMs: ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
      retryDelaysMs: ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
    });
    updateDevice(device.id, adoptedAsHighUpdate(status));
  } catch {
    markFailed(updateDevice, device.id, 'high', 'verifying');
  }
}

/**
 * High → Low: `POST /transport {"transport":"ble"}`, then a bounded BLE
 * reconnect (the firmware re-advertises and waits ≤30 s for a central before
 * reverting to Wi-Fi). The HTTP surface going away after an accepted request
 * is the documented expected teardown — `useSoftApJoin`'s status poll is
 * gated off while `energySwitch.target === 'low'` so the silence is not read
 * as the AP dying. Rejected (409 busy / 400) and failed (503) outcomes leave
 * the device on High and surface as `energySwitch: failed`.
 */
export async function switchToLow(
  device: Device,
  options: { updateDevice: UpdateDevice },
): Promise<void> {
  const { updateDevice } = options;
  markSwitching(updateDevice, device.id, 'low');

  const baseUrl = device.ip ? `http://${device.ip}` : undefined;
  let outcome: TransportSwitchOutcome;
  try {
    outcome = await postTransport('ble', baseUrl);
  } catch {
    markFailed(updateDevice, device.id, 'low', 'requesting');
    return;
  }
  if (outcome.kind === 'rejected' || outcome.kind === 'failed') {
    markFailed(updateDevice, device.id, 'low', 'requesting');
    return;
  }

  // Accepted ('switching') — or a no-op 'active' answer, which per contract
  // means BLE is already the active transport; either way the path forward is
  // the same BLE reconnect. Forced onto the BLE channel (the live Device still
  // says 'high' until the pair proves the switch) with the U8 boot probe off
  // (adopting the old HTTP surface as High would fight this switch).
  //
  // The device is re-advertising and we are chasing it: one `bringUp` row
  // covers the wait, and the reconnect attempts themselves are the verify.
  markStep(updateDevice, device.id, 'low', 'bringUp');
  for (let attempt = 0; attempt < ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS; attempt += 1) {
    await sleep(SOFTAP_BLE_RECONNECT_DELAY_MS);
    markStep(updateDevice, device.id, 'low', 'verifying');
    try {
      await connectDevice(device, { updateDevice, via: 'ble', skipBootProbe: true });
      // Paired: BLE is the live channel again (LINK_READY / TRANSPORT:ble
      // from the session confirm the steady state). Clear the Wi-Fi paint in
      // the same patch the mode flips in.
      updateDevice(device.id, { ...softApLostUpdate(), energySwitch: undefined });
      return;
    } catch {
      // Advertising may not be up yet — bounded retry. Back to the wait row so
      // the list does not sit on `verifying` through the whole sleep.
      markStep(updateDevice, device.id, 'low', 'bringUp');
    }
  }
  // Out of attempts: the firmware's bounded wait expires and it reverts to
  // Wi-Fi (re-reports TRANSPORT:wifi_*); the app stays High and surfaces it.
  markFailed(updateDevice, device.id, 'low', 'verifying');
}
