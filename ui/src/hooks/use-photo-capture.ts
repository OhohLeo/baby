import { useCallback, useEffect, useRef, useState } from 'react';
import {
  HTTP_CAPTURE_RETRY_DELAYS_MS,
  HTTP_CAPTURE_TIMEOUT_MS,
  PHOTO_CAPTURE_TIMEOUT_MS,
} from '@/constants/ble';
import * as ble from '@/services/ble';
import * as deviceLane from '@/services/device-lane';
import { postCapture } from '@/services/http';
import { usePhotosStore } from '@/stores/photos-store';
import type { Device } from '@/types/device';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';

/**
 * Taking a photo, from wherever the user asks for it.
 *
 * Extracted from `PhotosScreen` when the library gained its own capture
 * control: this is ~50 lines of transport-sensitive state machine, and two
 * copies of it would drift — the failure mode being that one screen keeps
 * working while the other silently stops reporting results.
 *
 * Capture is a STRICT split by connection mode (exclusive energy modes):
 * Bluetooth ⇒ BLE `CAPTURE`, whose result arrives later as a `PHOTO:<id>`
 * Status token; Wi-Fi ⇒ `POST /capture`, which is synchronous and carries the
 * id in its response. Never "whichever link happens to be up" — mixing the
 * paths would race two different result deliveries, and on Wi-Fi there IS no
 * BLE by contract.
 */

export type PhotoCapture = {
  capture: () => Promise<void>;
  capturing: boolean;
  /** The last attempt failed. Cleared when a new one starts. */
  failed: boolean;
  canCapture: boolean;
};

export function usePhotoCapture(
  device: Device | null,
  onCaptured?: (deviceId: string, photoId: number, takenAt?: number) => void,
): PhotoCapture {
  const setLatestPhotoId = usePhotosStore((state) => state.setLatestPhotoId);

  const isHigh = device != null && isWifiMode(connectionModeOf(device));
  const canCaptureHttp = isHigh && device?.ip != null && device.wifiState === 'connected';
  const canCaptureBle = !isHigh && device?.btState === 'connected';
  const canCapture = canCaptureHttp || canCaptureBle;

  const [capturing, setCapturing] = useState(false);
  const [failed, setFailed] = useState(false);

  const captureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const capturingRef = useRef(false);
  const readyRef = useRef<Promise<void>>(Promise.resolve());

  const deviceId = device?.id ?? null;

  const clearCaptureTimer = useCallback(() => {
    if (captureTimerRef.current !== null) {
      clearTimeout(captureTimerRef.current);
      captureTimerRef.current = null;
    }
  }, []);

  const finishCapture = useCallback(
    (didFail: boolean) => {
      clearCaptureTimer();
      capturingRef.current = false;
      setCapturing(false);
      setFailed(didFail);
    },
    [clearCaptureTimer],
  );

  // Keyed on the identity-stable fields, NOT on `device`. `updateDevice`
  // rebuilds the Device object on every patch (normalizeDevice({...prev,
  // ...updates})), so any TRANSPORT: token, HTTP status sync or retry
  // hook used to re-run this effect. Its cleanup then tore down the
  // subscription mid-capture, and — because the cleanup also cleared the
  // capture timer that the new effect body never re-arms — left
  // capturingRef stuck true: a permanent capturing spinner with a
  // Capture control that no-ops forever.
  // BLE photo tokens exist only in Bluetooth mode — on Wi-Fi the capture result
  // is the HTTP response body and there is no BLE central to subscribe with.
  // That is the same condition as `canCaptureBle` above, and it is read once
  // rather than restated: two copies would let the control's enabled state and
  // the subscription disagree about BLE readiness.

  useEffect(() => {
    if (deviceId === null || !canCaptureBle) {
      return;
    }

    const sub = ble.subscribePhotoEvents(deviceId, {
      onPhoto: () => {
        if (capturingRef.current) {
          finishCapture(false);
        }
      },
      onFailed: () => {
        if (capturingRef.current) {
          finishCapture(true);
        }
      },
    });
    readyRef.current = sub.ready;

    return () => {
      sub.remove();
    };
  }, [deviceId, canCaptureBle, finishCapture]);

  // A capture belongs to one device: switching away (or unmounting) abandons
  // it, so drop the pending state rather than leaving the spinner up for a
  // device we are no longer listening to.
  useEffect(
    () => () => {
      clearCaptureTimer();
      capturingRef.current = false;
      setCapturing(false);
    },
    [deviceId, clearCaptureTimer],
  );

  const capture = useCallback(async () => {
    if (!device || !canCapture || capturingRef.current) {
      return;
    }
    setFailed(false);
    capturingRef.current = true;
    setCapturing(true);

    if (canCaptureHttp) {
      // Silence the background sweep for the duration. The device serves one
      // visitor at a time and may sit in its own bounded wait before
      // answering, so without this the shutter queues behind a photo already
      // streaming — seconds of nothing, for the one action the user is
      // actually watching.
      const release = deviceLane.hold();
      // `POST /capture` is synchronous — the response IS the result, id
      // included — so there is no `PHOTO:<id>` BLE wait to bound and
      // `PHOTO_CAPTURE_TIMEOUT_MS` / `captureTimerRef` do not apply on this
      // path; `postCapture`'s own timeout+retry budget is the only bound.
      try {
        const outcome = await postCapture(`http://${device.ip}`, {
          timeoutMs: HTTP_CAPTURE_TIMEOUT_MS,
          retryDelaysMs: HTTP_CAPTURE_RETRY_DELAYS_MS,
        });
        if (outcome.kind === 'captured') {
          setLatestPhotoId(device.id, outcome.id);
          // `takenAt`: the device's capture time, absent when its clock was unset.
          onCaptured?.(device.id, outcome.id, outcome.takenAt);
          finishCapture(false);
        } else {
          // 'in_progress' (409) or 'failed' (503) — both real, current answers.
          console.warn('usePhotoCapture: HTTP capture did not succeed', outcome);
          finishCapture(true);
        }
      } catch (err) {
        console.warn('usePhotoCapture: postCapture failed', err);
        finishCapture(true);
      } finally {
        release();
      }
      return;
    }

    clearCaptureTimer();
    captureTimerRef.current = setTimeout(() => {
      if (capturingRef.current) {
        finishCapture(true);
      }
    }, PHOTO_CAPTURE_TIMEOUT_MS);

    try {
      await readyRef.current;
      await ble.capturePhoto(device.id);
    } catch (err) {
      console.warn('usePhotoCapture: capturePhoto failed', err);
      finishCapture(true);
    }
  }, [
    device,
    canCapture,
    canCaptureHttp,
    clearCaptureTimer,
    finishCapture,
    onCaptured,
    setLatestPhotoId,
  ]);

  return { capture, capturing, failed, canCapture };
}
