import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import AppBar from '@/components/AppBar';
import M3Card from '@/components/M3Card';
import SoftApManualFallback from '@/components/SoftApManualFallback';
import {
  HTTP_CAPTURE_RETRY_DELAYS_MS,
  HTTP_CAPTURE_TIMEOUT_MS,
  PHOTO_CAPTURE_TIMEOUT_MS,
} from '@/constants/ble';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { requestSoftApRejoin } from '@/hooks/useSoftApJoin';
import * as ble from '@/services/ble';
import { postCapture } from '@/services/http';
import { selectLatestPhotoId, usePhotosStore } from '@/stores/photos-store';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import { PHOTO_PREVIEW_TIMEOUT_MS, photoUrl } from '@/utils/photos';

/**
 * States of the preview card, which is WI-FI-MODE ONLY — Bluetooth mode has no preview
 * to be in any state of, so it never renders the card and this union has no
 * "you need Wi-Fi mode" member.
 */
type PreviewState = 'empty' | 'waitingForWifi' | 'rejoining' | 'loading' | 'photo' | 'error';

const PhotosScreen = () => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { devices, selectedDevice, openDevices } = useDevicesPanel();
  const device = selectedDevice ?? devices[0] ?? null;

  const latestId = usePhotosStore((state) =>
    device ? selectLatestPhotoId(state, device.id) : undefined,
  );
  const setLatestPhotoId = usePhotosStore((state) => state.setLatestPhotoId);

  // Capture is a STRICT split by connection mode (exclusive-energy-modes): Bluetooth ⇒
  // BLE `CAPTURE` (result via `PHOTO:<id>` token), Wi-Fi ⇒ `POST /capture`
  // (synchronous, id in the response). Never by "whichever link happens to be
  // up" — mixing the paths would race two different capture-result deliveries,
  // and on Wi-Fi there IS no BLE by contract. Preview exists only on Wi-Fi.
  const isHigh = device != null && isWifiMode(connectionModeOf(device));
  const canCaptureHttp = isHigh && device?.ip != null && device.wifiState === 'connected';
  const canCaptureBle = !isHigh && device?.btState === 'connected';
  const canCapture = canCaptureHttp || canCaptureBle;
  // Preview mounting tolerates wifiState 'error': one failed /health probe
  // flips it (wifiReachabilityErrorUpdate) while the SoftAP route is usually
  // still fine, and unmounting the <Image> on that blip aborts an in-flight
  // download and throws away every byte it already had. Capture stays strict
  // ('connected' only) — POSTing into a link that just failed a probe would
  // only burn its retry budget. A loaded photo keeps showing through the
  // blip; a still-loading one is bounded by PHOTO_PREVIEW_TIMEOUT_MS.
  const previewReachable =
    isHigh &&
    device?.ip != null &&
    (device.wifiState === 'connected' || device.wifiState === 'error');

  const [capturing, setCapturing] = useState(false);
  const [captureFailed, setCaptureFailed] = useState(false);
  const [imageNonce, setImageNonce] = useState(0);
  const [previewStatus, setPreviewStatus] = useState<{
    key: string;
    status: 'loading' | 'ok' | 'error';
  } | null>(null);

  const captureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const capturingRef = useRef(false);
  const photoSubRef = useRef<ble.StatusSubscription | null>(null);
  const readyRef = useRef<Promise<void>>(Promise.resolve());

  const imageKey = latestId !== undefined && previewReachable ? `${latestId}-${imageNonce}` : null;

  const clearCaptureTimer = useCallback(() => {
    if (captureTimerRef.current !== null) {
      clearTimeout(captureTimerRef.current);
      captureTimerRef.current = null;
    }
  }, []);

  const clearPreviewTimer = useCallback(() => {
    if (previewTimerRef.current !== null) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
  }, []);

  const finishCapture = useCallback(
    (failed: boolean) => {
      clearCaptureTimer();
      capturingRef.current = false;
      setCapturing(false);
      setCaptureFailed(failed);
    },
    [clearCaptureTimer],
  );

  // Keyed on the identity-stable fields, NOT on `device`. `updateDevice`
  // rebuilds the Device object on every patch (normalizeDevice({...prev,
  // ...updates})), so any TRANSPORT: token, HTTP status sync or retry
  // hook used to re-run this effect. Its cleanup then tore down the
  // subscription mid-capture, and — because the cleanup also cleared the
  // capture/preview timers that the new effect body never re-arms — left
  // capturingRef stuck true: a permanent 'photos.capturing' spinner with a
  // Capture button that no-ops forever.
  const deviceId = device?.id ?? null;
  // BLE photo tokens exist only in Bluetooth mode — on Wi-Fi the capture result is
  // the HTTP response body and there is no BLE central to subscribe with.
  const bleConnected = !isHigh && device?.btState === 'connected';

  useEffect(() => {
    if (deviceId === null || !bleConnected) {
      photoSubRef.current?.remove();
      photoSubRef.current = null;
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
    photoSubRef.current = sub;
    readyRef.current = sub.ready;

    return () => {
      sub.remove();
      photoSubRef.current = null;
    };
  }, [deviceId, bleConnected, finishCapture]);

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

  // Preview timer is tied to the <Image> lifecycle, so it only needs clearing
  // when the screen goes away.
  useEffect(() => clearPreviewTimer, [clearPreviewTimer]);

  // These three MUST be identity-stable for a given mounted image:
  // react-native-web's <Image> keeps onLoadStart/onLoad/onError in the deps
  // of its internal load effect, and re-running that effect aborts the
  // in-flight request and starts the download over. Inline arrows therefore
  // looped — onLoadStart → setPreviewStatus → render → new identities →
  // abort + reload → onLoadStart — flashing the picture, resetting the TCP
  // stream mid-transfer and hammering the device with repeated GETs.
  const handlePreviewLoadStart = useCallback(() => {
    if (imageKey === null) {
      return;
    }
    setPreviewStatus({ key: imageKey, status: 'loading' });
    clearPreviewTimer();
    previewTimerRef.current = setTimeout(() => {
      setPreviewStatus({ key: imageKey, status: 'error' });
    }, PHOTO_PREVIEW_TIMEOUT_MS);
  }, [imageKey, clearPreviewTimer]);

  const handlePreviewLoad = useCallback(() => {
    if (imageKey === null) {
      return;
    }
    clearPreviewTimer();
    setPreviewStatus({ key: imageKey, status: 'ok' });
  }, [imageKey, clearPreviewTimer]);

  const handlePreviewError = useCallback(() => {
    if (imageKey === null) {
      return;
    }
    clearPreviewTimer();
    setPreviewStatus({ key: imageKey, status: 'error' });
  }, [imageKey, clearPreviewTimer]);

  const resolvedPreview =
    imageKey !== null && previewStatus?.key === imageKey ? previewStatus.status : null;

  // Only ever read while `isHigh` — the card it drives is not rendered on Bluetooth.
  const previewState: PreviewState = (() => {
    if (latestId === undefined) {
      return 'empty';
    }
    // A re-join is the app reattaching to a SoftAP the OS tore down (usually
    // because we were backgrounded). It is transient and self-healing, so it
    // must NOT fall through to the waiting copy as if nothing were happening.
    if (device?.apJoinState === 'rejoining') {
      return 'rejoining';
    }
    if (!previewReachable) {
      return 'waitingForWifi';
    }
    if (resolvedPreview === 'error') {
      return 'error';
    }
    if (resolvedPreview === 'ok') {
      return 'photo';
    }
    return 'loading';
  })();

  const onCapture = async () => {
    if (!device || !canCapture || capturingRef.current) {
      return;
    }
    setCaptureFailed(false);
    capturingRef.current = true;
    setCapturing(true);

    if (canCaptureHttp) {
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
          finishCapture(false);
        } else {
          // 'in_progress' (409) or 'failed' (503) — both real, current answers.
          console.warn('PhotosScreen: HTTP capture did not succeed', outcome);
          finishCapture(true);
        }
      } catch (err) {
        console.warn('PhotosScreen: postCapture failed', err);
        finishCapture(true);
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
      console.warn('PhotosScreen: capturePhoto failed', err);
      finishCapture(true);
    }
  };

  const onRetryPreview = () => {
    setImageNonce((n) => n + 1);
  };

  const imageUri =
    device && latestId !== undefined && previewReachable
      ? photoUrl(`http://${device.ip}`, latestId)
      : null;

  // `useSoftApJoin` gave up on the automatic SoftAP join (declined, unsupported,
  // or out of retries) — but it is mounted from `DeviceBleSession` at AppShell
  // level, not from the connection modal, which unmounts the instant the user leaves
  // Settings for Photos. Gated on `currentTransport === 'wifi_ap'` too: unlike
  // the modal (reset by its own local state), `apJoinState` is never cleared
  // when the device moves off SoftAP, so a stale 'manual'/'unsupported' must not
  // be shown once the device is on a different transport.
  const showApManualFallback =
    device?.currentTransport === 'wifi_ap' &&
    (device.apJoinState === 'manual' || device.apJoinState === 'unsupported');

  const handleRetryApJoin = () => {
    if (device) {
      requestSoftApRejoin(device.id);
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: t.bg }]}
      contentContainerStyle={styles.content}
    >
      <AppBar title={translate('photos.title')} />

      {!device ? (
        <M3Card elevated style={styles.card} contentStyle={styles.cardContent}>
          <Text style={[styles.body, { color: t.onSurface }]}>
            {translate('settings.noDeviceSelected')}
          </Text>
          <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
            {translate('settings.openDevicesHint')}
          </Text>
          <Button
            mode="outlined"
            onPress={openDevices}
            accessibilityLabel={translate('nav.openDevices')}
          >
            {translate('common.devices')}
          </Button>
        </M3Card>
      ) : (
        <>
          {showApManualFallback && (
            <M3Card elevated style={styles.card} contentStyle={styles.cardContent}>
              <Text style={[styles.body, { color: t.onSurface }]}>
                {translate('photos.hotspotJoinTitle')}
              </Text>
              <SoftApManualFallback onRetry={handleRetryApJoin} />
            </M3Card>
          )}

          {/* Preview is a Wi-Fi-mode capability (it is an HTTP GET on the
              device). In Bluetooth mode the whole card goes away rather than standing
              there explaining itself: the screen is then just the one action
              Bluetooth mode can actually perform. */}
          {isHigh && (
            <M3Card elevated style={styles.card} contentStyle={styles.previewCard}>
              {previewState === 'empty' && (
                <Text style={[styles.body, { color: t.onSurfaceVar }]}>
                  {translate('photos.empty')}
                </Text>
              )}
              {previewState === 'waitingForWifi' && (
                <Text style={[styles.body, { color: t.onSurfaceVar }]}>
                  {translate('photos.waitingForWifi')}
                </Text>
              )}
              {previewState === 'rejoining' && (
                <View style={styles.centered}>
                  <ActivityIndicator />
                  <Text style={[styles.body, { color: t.onSurfaceVar }]}>
                    {translate('wifi.rejoiningHotspot')}
                  </Text>
                </View>
              )}
              {previewState === 'loading' && (
                <View style={styles.centered}>
                  <ActivityIndicator />
                  <Text style={[styles.body, { color: t.onSurfaceVar }]}>
                    {translate('photos.loading')}
                  </Text>
                </View>
              )}
              {previewState === 'error' && (
                <View style={styles.centered}>
                  <Text style={[styles.body, { color: t.error }]}>
                    {translate('photos.loadFailed')}
                  </Text>
                  <Pressable
                    onPress={onRetryPreview}
                    accessibilityLabel={translate('photos.retry')}
                  >
                    <Text style={[styles.retry, { color: t.primary }]}>
                      {translate('photos.retry')}
                    </Text>
                  </Pressable>
                </View>
              )}
              {imageUri !== null &&
                imageKey !== null &&
                previewState !== 'error' &&
                // Dropped while re-joining so the notice is the only thing in the
                // card; remounting when apJoinState leaves 'rejoining' reloads the
                // photo over the restored route.
                previewState !== 'rejoining' && (
                  <Image
                    key={imageKey}
                    source={{ uri: imageUri }}
                    style={[styles.image, previewState === 'loading' && styles.imageHidden]}
                    resizeMode="contain"
                    accessibilityLabel={translate('photos.previewLabel', { name: device.short })}
                    onLoadStart={handlePreviewLoadStart}
                    onLoad={handlePreviewLoad}
                    onError={handlePreviewError}
                  />
                )}
            </M3Card>
          )}

          {captureFailed && (
            <Text style={[styles.fail, { color: t.error }]}>
              {translate('photos.captureFailed')}
            </Text>
          )}

          {!canCapture && (
            <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
              {translate(isHigh ? 'photos.waitingForWifi' : 'photos.needsBle')}
            </Text>
          )}

          {capturing ? (
            <View style={styles.capturingRow}>
              <ActivityIndicator />
              <Text style={[styles.body, { color: t.onSurfaceVar }]}>
                {translate('photos.capturing')}
              </Text>
            </View>
          ) : (
            <Button
              mode="contained"
              icon={mapIcon('photo_camera')}
              onPress={() => {
                void onCapture();
              }}
              disabled={!canCapture}
              accessibilityLabel={translate('photos.capture')}
            >
              {translate('photos.capture')}
            </Button>
          )}
        </>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  card: { marginBottom: 4 },
  cardContent: { gap: 8 },
  previewCard: {
    minHeight: 220,
    aspectRatio: 4 / 3,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  body: { fontSize: 15, textAlign: 'center' },
  hint: { fontSize: 13, textAlign: 'center' },
  fail: { fontSize: 14, textAlign: 'center' },
  retry: { fontSize: 15, fontWeight: '600', marginTop: 8 },
  centered: { alignItems: 'center', gap: 8, padding: 12 },
  capturingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    minHeight: 40,
  },
  image: { width: '100%', height: '100%' },
  imageHidden: { opacity: 0, position: 'absolute' },
});

export default PhotosScreen;
