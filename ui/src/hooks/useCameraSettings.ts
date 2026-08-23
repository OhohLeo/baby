import { useCallback, useEffect, useRef, useState } from 'react';
import type { Device } from '@/types/device';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import { fetchCameraSettings, putCameraSettings } from '@/services/http';
import { queryCameraSettings, writeCameraSetting, subscribeStatusTokens } from '@/services/ble';
import { useCameraStore, selectCameraSettings } from '@/stores/camera-store';
import {
  parseCameraSettingsToken,
  type CameraSettings,
  type CameraSettingsReport,
} from '@/utils/camera-settings';

type Status = 'idle' | 'loading' | 'saving' | 'rejected' | 'unreachable';

export type UseCameraSettings = {
  settings: CameraSettingsReport | undefined;
  status: Status;
  /** Change one setting. Resolves once the outcome is known (or timed out). */
  update: <K extends keyof CameraSettings>(key: K, value: CameraSettings[K]) => Promise<void>;
  refresh: () => Promise<void>;
};

/**
 * How long to wait for the BLE `CAM:` reply before calling a write rejected.
 *
 * There is no rejection token by contract — the device answers an accepted
 * write with `CAM:<csv>` and a rejected one with SILENCE — so on BLE the only
 * way to observe a rejection is to stop waiting. Generous enough that a slow
 * link is not mistaken for a refusal.
 */
const BLE_REPLY_TIMEOUT_MS = 4000;

/**
 * Read and write the device's camera settings over whichever transport is
 * currently active.
 *
 * The transport is chosen per call from the connection mode, exactly as capture
 * is in `PhotosScreen` — never by "whichever link happens to be up". Under the
 * exclusivity invariant only one radio is live at a time, so guessing would
 * race two different delivery paths.
 *
 * The device's reply always wins over the cached copy: it may clamp a value the
 * fitted sensor cannot reach, so rendering an optimistic local value would show
 * the user a setting the device never accepted.
 */
export function useCameraSettings(device: Device | null): UseCameraSettings {
  const cached = useCameraStore((s) => (device ? selectCameraSettings(s, device.id) : undefined));
  const setSettings = useCameraStore((s) => s.setSettings);
  const [status, setStatus] = useState<Status>('idle');

  // Resolver for the in-flight BLE write, so the `CAM:` notify can complete the
  // promise the caller is awaiting. A ref rather than state: it must not
  // re-render, and it must survive the render the notify triggers.
  const pendingBle = useRef<((report: CameraSettingsReport | null) => void) | null>(null);

  // Transport by connection MODE, then confirmed against the link actually
  // being up — the same belt-and-braces PhotosScreen:77-86 uses for capture, so
  // the panel and the shutter agree on what "on Wi-Fi" means.
  //
  // Mode alone is not enough: `adoptedAsWifiUpdate` can leave a device in
  // `wifi_network` with no `ip` (the /status `ip` field is optional), and a
  // switch in flight has the mode moved before the link is up. Both would send
  // a read down the HTTP branch with nothing to talk to.
  const overWifi = device !== null && isWifiMode(connectionModeOf(device));
  const baseUrl = device?.ip != null ? `http://${device.ip}` : null;
  const wifiUp = overWifi && baseUrl !== null && device?.wifiState === 'connected';
  const bleUp = !overWifi && device?.btState === 'connected';

  // One subscription for the whole panel: `CAM:` arrives on the shared Status
  // characteristic, and it is the reply to both GET_CAM and an accepted
  // SET_CAM:. Storing it centrally means a reply that arrives after the caller
  // gave up still updates the UI rather than being dropped.
  useEffect(() => {
    if (device === null || overWifi || device.btState !== 'connected') return;
    const sub = subscribeStatusTokens(device.id, (token) => {
      const report = parseCameraSettingsToken(token);
      if (report === null) return; // not a CAM: token, or malformed
      setSettings(device.id, report);
      const resolve = pendingBle.current;
      pendingBle.current = null;
      resolve?.(report);
    });
    return () => sub.remove();
  }, [device, overWifi, setSettings]);

  const refresh = useCallback(async () => {
    if (device === null) return;
    setStatus('loading');
    try {
      if (overWifi) {
        if (!wifiUp || baseUrl === null) {
          setStatus('unreachable');
          return;
        }
        const report = await fetchCameraSettings(baseUrl);
        if (report === null) {
          setStatus('unreachable');
          return;
        }
        setSettings(device.id, report);
        setStatus('idle');
        return;
      }
      // BLE: the reply lands on the subscription above.
      if (!bleUp) {
        setStatus('unreachable');
        return;
      }
      await queryCameraSettings(device.id);
      setStatus('idle');
    } catch {
      setStatus('unreachable');
    }
  }, [device, overWifi, wifiUp, bleUp, baseUrl, setSettings]);

  const update = useCallback(
    async <K extends keyof CameraSettings>(key: K, value: CameraSettings[K]) => {
      if (device === null) return;
      setStatus('saving');
      try {
        if (overWifi) {
          if (!wifiUp || baseUrl === null) {
            setStatus('unreachable');
            return;
          }
          const outcome = await putCameraSettings(
            { [key]: value } as Partial<CameraSettings>,
            baseUrl,
          );
          if (outcome.kind === 'applied') {
            setSettings(device.id, outcome.settings);
            setStatus('idle');
          } else if (outcome.kind === 'rejected') {
            setStatus('rejected');
          } else {
            setStatus('unreachable');
          }
          return;
        }

        if (!bleUp) {
          setStatus('unreachable');
          return;
        }
        // BLE: a rejected write is answered with silence, so waiting for the
        // `CAM:` notify to NOT arrive is the only way to detect it.
        const reply = new Promise<CameraSettingsReport | null>((resolve) => {
          pendingBle.current = resolve;
          setTimeout(() => {
            if (pendingBle.current === resolve) {
              pendingBle.current = null;
              resolve(null);
            }
          }, BLE_REPLY_TIMEOUT_MS);
        });
        await writeCameraSetting(device.id, key, value as string | number);
        setStatus((await reply) === null ? 'rejected' : 'idle');
      } catch {
        setStatus('unreachable');
      }
    },
    [device, overWifi, wifiUp, bleUp, baseUrl, setSettings],
  );

  return { settings: cached, status, update, refresh };
}
