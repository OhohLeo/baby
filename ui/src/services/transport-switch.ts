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
import type { Device, EnergyMode } from '@/types/device';
import { connectDevice } from '@/utils/connect-device';
import {
  connectedDeviceUpdate,
  energyModeHighUpdate,
  softApLostUpdate,
  statusSyncUpdate,
} from '@/utils/wifi-provisioning';

type UpdateDevice = (deviceId: string, updates: Partial<Device>) => void;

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

function markSwitching(updateDevice: UpdateDevice, deviceId: string, target: EnergyMode): void {
  updateDevice(deviceId, { energySwitch: { target, state: 'switching' } });
}

function markFailed(updateDevice: UpdateDevice, deviceId: string, target: EnergyMode): void {
  updateDevice(deviceId, { energySwitch: { target, state: 'failed' } });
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
    markFailed(updateDevice, device.id, 'high');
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
      .catch(() => {
        done(null);
      });
  });

  if (ip === null) {
    markFailed(updateDevice, device.id, 'high');
    return;
  }
  // `ip` + `currentTransport:'wifi_ap'` arm `useSoftApJoin`, which performs
  // the join + verify and resolves the switch (energyModeHighUpdate on proven
  // health, energySwitch 'failed' on join/health failure). The subsequent BLE
  // drop is expected — energySwitch is still {target:'high', 'switching'}.
  updateDevice(device.id, connectedDeviceUpdate(ip, 'ap'));
}

async function switchToHighViaSta(device: Device, updateDevice: UpdateDevice): Promise<void> {
  try {
    await ble.switchTransport(device.id, 'wifi');
  } catch {
    markFailed(updateDevice, device.id, 'high');
    return;
  }
  // The device now emits SWITCHING:wifi (mirrored by the session into
  // energySwitch), joins the stored home network, tears BLE down, and
  // registers mDNS. Bounded confirm over the default host (`baby.local`,
  // EXPO_PUBLIC_API_URL in e2e). A device-side SWITCH_FAILED:wifi (e.g. no
  // stored credentials) surfaces over BLE well before this budget expires;
  // marking failed again on exhaustion is idempotent.
  try {
    const status = await fetchStatus(undefined, {
      timeoutsMs: ENERGY_SWITCH_STA_CONFIRM_TIMEOUTS_MS,
      retryDelaysMs: ENERGY_SWITCH_STA_CONFIRM_RETRY_DELAYS_MS,
    });
    updateDevice(device.id, {
      connected: true,
      ip: status.ip,
      ...statusSyncUpdate(status),
      ...energyModeHighUpdate(),
    });
  } catch {
    markFailed(updateDevice, device.id, 'high');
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
    markFailed(updateDevice, device.id, 'low');
    return;
  }
  if (outcome.kind === 'rejected' || outcome.kind === 'failed') {
    markFailed(updateDevice, device.id, 'low');
    return;
  }

  // Accepted ('switching') — or a no-op 'active' answer, which per contract
  // means BLE is already the active transport; either way the path forward is
  // the same BLE reconnect. `energyMode` is pinned 'low' on the snapshot so
  // `connectDevice` takes its BLE branch (the live Device still says 'high'
  // until the pair proves the switch) and skips the U8 boot probe (an
  // energySwitch is in flight).
  const target: Device = {
    ...device,
    energyMode: 'low',
    energySwitch: { target: 'low', state: 'switching' },
  };
  for (let attempt = 0; attempt < ENERGY_SWITCH_BLE_RECONNECT_ATTEMPTS; attempt += 1) {
    await sleep(SOFTAP_BLE_RECONNECT_DELAY_MS);
    try {
      await connectDevice(target, {
        updateDevice,
        // Only read on the High/HTTP branch, which this pinned snapshot
        // cannot take — kept to satisfy the shared helper's signature.
        connectionFailedMessage: 'switch-to-low: BLE reconnect failed',
      });
      // Paired: BLE is the live channel again (LINK_READY / TRANSPORT:ble
      // from the session confirm the steady state). Clear the Wi-Fi paint in
      // the same patch the mode flips in.
      updateDevice(device.id, { ...softApLostUpdate(), energySwitch: undefined });
      return;
    } catch {
      // Advertising may not be up yet — bounded retry.
    }
  }
  // Out of attempts: the firmware's bounded wait expires and it reverts to
  // Wi-Fi (re-reports TRANSPORT:wifi_*); the app stays High and surfaces it.
  markFailed(updateDevice, device.id, 'low');
}
