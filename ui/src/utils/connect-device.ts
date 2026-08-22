import { Device } from '@/types/device';
import * as ble from '@/services/ble';
import { fetchHealth, fetchStatus } from '@/services/http';
import { BOOT_STATUS_PROBE_TIMEOUT_MS } from '@/constants/ble';
import type { Key } from '@/i18n/translations';
import type { NotifyPayload } from '@/types/notification';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import {
  adoptedAsWifiUpdate,
  httpRetryDeviceHooks,
  softApLostUpdate,
} from '@/utils/wifi-provisioning';

type Translate = (key: Key, options?: Record<string, string | number>) => string;

type ConnectDeviceDeps = {
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
  /**
   * Force the channel instead of deriving it from the device's connection mode.
   * The switch/fallback paths pass `'ble'`: the live Device still says Wi-Fi
   * until the pair proves otherwise, but BLE is what must be attempted.
   */
  via?: 'ble' | 'http';
  /**
   * Skip the U8 boot probe below. Set by callers driving a mode change: the
   * HTTP surface answering would be the OLD transport, and adopting it as Wi-Fi
   * would fight the switch they are running.
   */
  skipBootProbe?: boolean;
  /** Surfaced by the HTTP branch only — `via: 'ble'` callers need not pass it. */
  connectionFailedMessage?: string;
};

/**
 * Establish a link for a remembered device, keyed on its ENERGY MODE
 * (exclusive-energy-modes): Wi-Fi → HTTP health check (the only channel that
 * exists on Wi-Fi), Bluetooth → BLE GATT pair. Updates `btState`/`wifiState` through
 * connecting → connected | error so ConnectionIcons can reflect progress.
 *
 * Boot reconciliation (U8): when the BLE pair fails for a Bluetooth-mode device — and no
 * mode switch is in flight — the device may still be on Wi-Fi from a session the
 * app lost track of (there is no boot rejoin any more: the device stores no
 * credentials and always wakes on Bluetooth, so this covers a live session, not
 * a reboot). One short `GET /status` probe against the default host answers
 * that: on success the device is adopted as Wi-Fi; on failure the original BLE
 * error stands.
 */
export async function connectDevice(
  device: Device,
  { updateDevice, via, skipBootProbe = false, connectionFailedMessage }: ConnectDeviceDeps,
): Promise<void> {
  const channel = via ?? (isWifiMode(connectionModeOf(device)) ? 'http' : 'ble');
  if (channel === 'http') {
    updateDevice(device.id, { wifiState: 'connecting', connected: false });
    const target = device.ip ? `http://${device.ip}` : undefined;
    const ok = await fetchHealth(target, httpRetryDeviceHooks(device.id, updateDevice));
    if (!ok) {
      // U8 IN REVERSE. The device forgets its network on every power cycle and
      // always comes back advertising on Bluetooth, so "remembered as Wi-Fi,
      // unreachable over HTTP" is now the ordinary state after a power cut — not
      // a fault. Chase it onto BLE before giving up, exactly as the BLE branch
      // below probes HTTP when a pair fails.
      //
      // Guarded like U8: a Wi-Fi-ADDED device has no BLE identity to pair with;
      // a switch in flight owns its own outcome; and `skipBootProbe` callers are
      // driving a mode change that this would fight.
      if (!skipBootProbe && device.connectionSwitch === undefined && device.transport !== 'wifi') {
        const paired = await ble.pairDevice(device.id).then(
          () => true,
          () => false,
        );
        if (paired) {
          // `softApLostUpdate` already encodes "back on BLE IS Bluetooth mode":
          // it clears the Wi-Fi paint and sets the mode, so the picker follows
          // the device instead of insisting on the link it used to have.
          updateDevice(device.id, {
            ...softApLostUpdate(),
            paired: true,
            connected: true,
            btState: 'connected',
          });
          return;
        }
      }
      // Mirror the BLE failure path: a device whose health check just failed
      // must not keep reporting `connected`, or DevicesList goes on offering
      // Disconnect for a link that is gone.
      updateDevice(device.id, { connected: false, wifiState: 'error' });
      throw new Error(connectionFailedMessage ?? 'Device health check failed');
    }
    updateDevice(device.id, { connected: true, wifiState: 'connected' });
    return;
  }

  updateDevice(device.id, {
    btState: 'connecting',
    connected: false,
    paired: false,
  });

  try {
    await ble.pairDevice(device.id);
    // A proven pair IS Bluetooth mode — under the exclusivity invariant BLE
    // being up means no Wi-Fi stack is. Stating it here is what stops a device
    // left at `'off'` by switchToOff from reading "No connection" forever:
    // `connectionMode` is persisted and `connectionModeOf` returns the stored
    // value first, so nothing else would ever clear it. Deliberately does NOT
    // touch `connectionSwitch` — switchToBluetooth owns that marker while its
    // bounded reconnect loop is still running.
    updateDevice(device.id, {
      paired: true,
      connected: true,
      btState: 'connected',
      connectionMode: 'bluetooth',
    });
  } catch (err) {
    // U8 — skipped while a connection switch is in flight: during a Wi-Fi→Bluetooth
    // switch the HTTP surface answering would be the OLD transport, and
    // adopting it as Wi-Fi would fight the switch in progress.
    if (!skipBootProbe && device.connectionSwitch === undefined) {
      const status = await fetchStatus(undefined, {
        timeoutMs: BOOT_STATUS_PROBE_TIMEOUT_MS,
        retryDelaysMs: [],
      }).catch(() => null);
      if (status !== null) {
        updateDevice(device.id, adoptedAsWifiUpdate(status));
        return;
      }
    }
    updateDevice(device.id, {
      paired: false,
      connected: false,
      btState: 'error',
    });
    throw err;
  }
}

type NotifyConnectDeps = {
  updateDevice: (deviceId: string, updates: Partial<Device>) => void;
  onNotify: (payload: NotifyPayload) => void;
  translate: Translate;
};

/** Connect and surface the result via the notification center. */
export function connectDeviceWithSnackbar(
  device: Device,
  { updateDevice, onNotify, translate }: NotifyConnectDeps,
): void {
  const connectionFailed = translate('devicesSheet.connectionFailed');
  void (async () => {
    try {
      await connectDevice(device, {
        updateDevice,
        connectionFailedMessage: connectionFailed,
      });
      onNotify({
        kind: 'connected',
        message: translate('devicesSheet.connectedMessage', { name: device.short }),
      });
    } catch (err) {
      console.warn('Device connect failed', err);
      const message = err instanceof Error ? err.message : connectionFailed;
      onNotify({
        kind: 'connection_failed',
        message: translate('devicesSheet.connectionFailedMessage', { message }),
      });
    }
  })();
}
