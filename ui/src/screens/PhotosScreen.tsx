import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Button, Text } from 'react-native-paper';
import AppBar from '@/components/AppBar';
import M3Card from '@/components/M3Card';
import {
  HTTP_CAPTURE_RETRY_DELAYS_MS,
  HTTP_CAPTURE_TIMEOUT_MS,
  PHOTO_CAPTURE_TIMEOUT_MS,
} from '@/constants/ble';
import { mapIcon } from '@/constants/icons';
import {
  LOAD_FULL_PHOTO,
  PHOTO_REVEAL_DURATION_MS,
  PHOTO_THUMB_TIMEOUT_MS,
} from '@/constants/photos';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import * as ble from '@/services/ble';
import { postCapture } from '@/services/http';
import { selectLatestPhotoId, usePhotosStore } from '@/stores/photos-store';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import { seedImageCache } from '@/utils/image-prefetch';
import { cacheThumb, getCachedThumb, type PhotoSizeLevel } from '@/utils/photo-cache';
import { PHOTO_PREVIEW_TIMEOUT_MS, photoUrl } from '@/utils/photos';

/**
 * States of the preview card, which is WI-FI-MODE ONLY — Bluetooth mode has no preview
 * to be in any state of, so it never renders the card and this union has no
 * "you need Wi-Fi mode" member.
 *
 * The photo arrives in two levels of detail, so there are three "something is
 * on screen" members, not one:
 *   thumbLoading — the small preview is up, the full photo is still streaming
 *   thumbOnly    — the small preview is up, the full photo FAILED
 *   photo        — the full photo is up
 *
 * `error` is reachable ONLY when nothing is on screen. A visible picture is
 * never replaced by an error message: that is an acceptance criterion, and the
 * resolution order below is what enforces it.
 */
type PreviewState =
  'empty' | 'waitingForWifi' | 'loading' | 'thumbLoading' | 'thumbOnly' | 'photo' | 'error';

/** Per-layer load status. */
type TierStatus = 'idle' | 'loading' | 'ok' | 'failed';

/** Both layers' status under one key, so a stale write can be discarded. */
type TierState = { key: string; thumb: TierStatus; full: TierStatus };

/** Resolved source for the thumb layer, keyed so a stale resolve is dropped. */
type ThumbSource = { key: string; uri: string; level: PhotoSizeLevel };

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
  // flips it (wifiReachabilityErrorUpdate) while the route is usually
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
  const [tiers, setTiers] = useState<TierState | null>(null);
  const [thumbSource, setThumbSource] = useState<ThumbSource | null>(null);

  const captureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const thumbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const capturingRef = useRef(false);
  const photoSubRef = useRef<ble.StatusSubscription | null>(null);
  const readyRef = useRef<Promise<void>>(Promise.resolve());
  const seededRef = useRef<string | null>(null);

  // Opacity of the full-resolution layer. Lazily-initialised state rather than
  // a ref because the value is READ DURING RENDER (it is a style prop), which
  // `react-hooks/refs` rightly forbids for refs. The setter is never called:
  // the Animated.Value object is stable for the component's lifetime and is
  // mutated by the driver, so this never triggers a re-render — which matters,
  // because a re-render mid-fade must not disturb an in-flight download.
  const [reveal] = useState(() => new Animated.Value(0));
  const revealAnimRef = useRef<Animated.CompositeAnimation | null>(null);
  const reduceMotionRef = useRef(false);

  const deviceId = device?.id ?? null;
  const imageKey =
    latestId !== undefined && previewReachable && deviceId !== null
      ? `${deviceId}-${latestId}-${imageNonce}`
      : null;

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

  const clearThumbTimer = useCallback(() => {
    if (thumbTimerRef.current !== null) {
      clearTimeout(thumbTimerRef.current);
      thumbTimerRef.current = null;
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

  // Read once. A live subscription is not worth it: the reveal is a 180 ms
  // one-shot, and a user toggling the OS setting mid-fade is not a case.
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (alive) {
          reduceMotionRef.current = enabled;
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Keyed on the identity-stable fields, NOT on `device`. `updateDevice`
  // rebuilds the Device object on every patch (normalizeDevice({...prev,
  // ...updates})), so any TRANSPORT: token, HTTP status sync or retry
  // hook used to re-run this effect. Its cleanup then tore down the
  // subscription mid-capture, and — because the cleanup also cleared the
  // capture/preview timers that the new effect body never re-arms — left
  // capturingRef stuck true: a permanent 'photos.capturing' spinner with a
  // Capture button that no-ops forever.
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

  // Preview timers are tied to the <Image> lifecycle, so they only need
  // clearing when the screen goes away.
  useEffect(() => {
    return () => {
      clearPreviewTimer();
      clearThumbTimer();
    };
  }, [clearPreviewTimer, clearThumbTimer]);

  const baseUrl = device?.ip != null ? `http://${device.ip}` : null;

  // Synchronous cache probe, deliberately during render rather than in an
  // effect: a hit must not cost an extra state round trip, because that is a
  // whole frame between "we already have this photo" and showing it. The read
  // is two stat calls (`exists`, `size`) and is a no-op on web.
  // Keyed on `imageKey`, which already folds in the device, the photo id and
  // the retry nonce — so an explicit Retry re-probes rather than reusing a hit.
  const cachedThumb = useMemo(
    () =>
      imageKey !== null && deviceId !== null && latestId !== undefined
        ? getCachedThumb(deviceId, latestId)
        : null,
    [imageKey, deviceId, latestId],
  );

  // Reset the reveal whenever the photo changes. Mutating an external
  // animation value is precisely what an effect is for.
  useEffect(() => {
    revealAnimRef.current?.stop();
    reveal.setValue(0);
  }, [imageKey, reveal]);

  // ---------------------------------------------------------------------
  // THUMB LEG. Sequential, never parallel: the device serves one connection
  // at a time from `WebServer::handleClient` on loopTask, and its bounded wait
  // for an in-progress preview stalls every other TCP request while it runs.
  // A parallel full-resolution request would queue behind that stall anyway,
  // with the 250-500 KB stream in front of the ~10 KB one.
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (
      imageKey === null ||
      deviceId === null ||
      latestId === undefined ||
      baseUrl === null ||
      cachedThumb !== null
    ) {
      return;
    }

    const key = imageKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PHOTO_THUMB_TIMEOUT_MS);
    let cancelled = false;

    void cacheThumb(deviceId, latestId, photoUrl(baseUrl, latestId, 'thumb'), controller.signal)
      .then((result) => {
        if (cancelled) {
          return;
        }
        // A null result is a cache failure, not a photo failure: fall back to
        // rendering the network URL straight into <Image>. That path cannot
        // read response headers, so the level is 'unknown' — which must still
        // run the full leg, or the app would pin itself at thumb resolution.
        setThumbSource(
          result === null
            ? { key, uri: photoUrl(baseUrl, latestId, 'thumb'), level: 'unknown' }
            : { key, uri: result.uri, level: result.level },
        );
      })
      .finally(() => clearTimeout(timer));

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [imageKey, deviceId, latestId, baseUrl, cachedThumb]);

  const downloaded = thumbSource !== null && thumbSource.key === imageKey ? thumbSource : null;
  const thumb = cachedThumb ?? downloaded;
  const thumbUri = imageKey !== null ? (thumb?.uri ?? null) : null;

  // The device answered a preview request with the full photo (old firmware,
  // or it could not produce a preview). The bytes on screen ARE the full
  // photo, so there is nothing to fetch a second time.
  const fullServedAsThumb = thumb?.level === 'full';
  const fullUri =
    LOAD_FULL_PHOTO &&
    imageKey !== null &&
    baseUrl !== null &&
    latestId !== undefined &&
    !fullServedAsThumb
      ? photoUrl(baseUrl, latestId)
      : null;

  /**
   * Will a second leg ever run for this photo?
   *
   * `false` for two different reasons that mean the same thing to the user —
   * what is on screen is all that is coming:
   *   - `LOAD_FULL_PHOTO` is off, so the app never asks for the full photo;
   *   - the device answered the preview request with the full photo
   *     (`X-Photo-Size: full`), so there is nothing left to fetch.
   *
   * This is what makes a settled thumb TERMINAL rather than intermediate. Both
   * the success and the failure branch of the state machine below key off it;
   * without that, `full` stays `'idle'` forever and the card strands in
   * `thumbLoading` (badge up, permanently) or `loading` (spinner, permanently).
   */
  const fullLegRuns = fullUri !== null;

  // ---------------------------------------------------------------------
  // LOAD HANDLERS.
  //
  // All six MUST be identity-stable for as long as their <Image> is mounted
  // with the same `uri`. react-native-web keeps onLoadStart/onLoad/onError/
  // onLoadEnd in the deps of its internal load effect
  // (node_modules/react-native-web/dist/exports/Image/index.js:262) and that
  // effect begins and ends with abortPendingRequest() (:227,254-261), so a new
  // identity for ANY of them cancels the in-flight download and restarts it
  // from byte zero.
  //
  // The two-layer version of that bug is a full-leg handler whose deps include
  // something the thumb leg writes: the thumb finishing then restarts the
  // half-downloaded full photo, with no error and no failing test — the
  // feature ships SLOWER than doing nothing. Never write
  // `onLoad={() => setFullLoaded(true)}`: a fresh arrow every render loops
  // load -> onLoad -> setState -> render -> abort -> load. So:
  //
  //   1. deps are exactly the tier key plus stable clear functions;
  //   2. every write is a functional updater, so no handler reads state;
  //   3. the stale-key guard lives INSIDE the updater, where it costs no
  //      identity;
  //   4. `key` props never encode status;
  //   5. style MAY depend on state — `style` is not in that dep list, which is
  //      why the reveal animation below is safe.
  // ---------------------------------------------------------------------
  /**
   * Apply a patch to the current photo's tier state, creating it if this is
   * the first event for this photo.
   *
   * Creating-on-write rather than resetting in an effect keeps the reset off
   * the render path (a synchronous setState in an effect cascades a render),
   * and makes the screen independent of event ORDER: nothing here assumes
   * `onLoadStart` fires before `onLoad`, so an image that resolves straight
   * from cache cannot strand the card in its loading state.
   *
   * Identity changes only with `imageKey`, i.e. only when the layers' URIs
   * change too — which is the condition the load handlers must satisfy.
   */
  const patchTier = useCallback(
    (patch: Partial<Omit<TierState, 'key'>>) => {
      setTiers((prev) =>
        prev !== null && prev.key === imageKey
          ? { ...prev, ...patch }
          : { key: imageKey ?? '', thumb: 'idle', full: 'idle', ...patch },
      );
    },
    [imageKey],
  );

  const handleThumbLoadStart = useCallback(() => {
    clearThumbTimer();
    patchTier({ thumb: 'loading' });
    thumbTimerRef.current = setTimeout(() => {
      setTiers((prev) =>
        prev !== null && prev.key === imageKey && prev.thumb === 'loading'
          ? { ...prev, thumb: 'failed' }
          : prev,
      );
    }, PHOTO_THUMB_TIMEOUT_MS);
  }, [clearThumbTimer, imageKey, patchTier]);

  const handleThumbLoad = useCallback(() => {
    clearThumbTimer();
    patchTier({ thumb: 'ok' });
    if (thumbUri !== null && seededRef.current !== thumbUri) {
      seededRef.current = thumbUri;
      seedImageCache(thumbUri);
    }
  }, [clearThumbTimer, patchTier, thumbUri]);

  // A thumb failure is never user-visible: it promotes to the full leg, which
  // is exactly the pre-feature behaviour.
  const handleThumbError = useCallback(() => {
    clearThumbTimer();
    console.warn('PhotosScreen: preview tier failed to load');
    patchTier({ thumb: 'failed' });
  }, [clearThumbTimer, patchTier]);

  const handleFullLoadStart = useCallback(() => {
    clearPreviewTimer();
    patchTier({ full: 'loading' });
    previewTimerRef.current = setTimeout(() => {
      setTiers((prev) =>
        prev !== null && prev.key === imageKey && prev.full !== 'ok'
          ? { ...prev, full: 'failed' }
          : prev,
      );
    }, PHOTO_PREVIEW_TIMEOUT_MS);
  }, [clearPreviewTimer, imageKey, patchTier]);

  const handleFullLoad = useCallback(() => {
    clearPreviewTimer();
    patchTier({ full: 'ok' });
    // Reveal only now: the pixels are already decoded and attached, so the
    // fade can never show a blank frame. Sharp-over-soft in perfect
    // registration (same captured frame, by contract), so the composite
    // improves monotonically and never dips.
    revealAnimRef.current?.stop();
    if (reduceMotionRef.current) {
      reveal.setValue(1);
      return;
    }
    const anim = Animated.timing(reveal, {
      toValue: 1,
      duration: PHOTO_REVEAL_DURATION_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: Platform.OS !== 'web',
    });
    revealAnimRef.current = anim;
    anim.start();
  }, [clearPreviewTimer, patchTier, reveal]);

  const handleFullError = useCallback(() => {
    clearPreviewTimer();
    console.warn('PhotosScreen: full-resolution photo failed to load');
    patchTier({ full: 'failed' });
  }, [clearPreviewTimer, patchTier]);

  const resolved = tiers !== null && tiers.key === imageKey ? tiers : null;
  const thumbSettled =
    resolved !== null && (resolved.thumb === 'ok' || resolved.thumb === 'failed');
  // Derived, not synced through an effect: the full layer mounts as soon as
  // the thumb leg settles, and its own onLoadStart moves it to 'loading'.
  const showFullLayer = fullLegRuns && thumbSettled;
  // Exactly ONE layer carries the accessible label at any moment — two would
  // make `getByLabelText` ambiguous for Playwright and Maestro alike. It is
  // whichever layer the user is actually looking at, which is the full one
  // only once it is both mounted and loaded. When the device substituted the
  // full photo for a preview request there IS no second layer, so the thumb
  // keeps the label and the picture stays labelled.
  const fullIsShown = showFullLayer && resolved?.full === 'ok';

  // Only ever read while `isHigh` — the card it drives is not rendered on Bluetooth.
  const previewState: PreviewState = (() => {
    if (latestId === undefined) {
      return 'empty';
    }
    if (!previewReachable) {
      return 'waitingForWifi';
    }
    if (resolved === null) {
      return 'loading';
    }
    if (resolved.full === 'ok') {
      return 'photo';
    }
    if (resolved.thumb === 'ok') {
      // No second leg is coming, so this IS the finished state. Covers both
      // `LOAD_FULL_PHOTO` off and the device having substituted the full
      // photo for the preview request.
      if (!fullLegRuns) {
        return 'photo';
      }
      return resolved.full === 'failed' ? 'thumbOnly' : 'thumbLoading';
    }
    // Nothing decodable is on screen, so this is the ONLY branch that may
    // surface an error. When no second leg is coming, a failed thumb is
    // already the end of the road — waiting for a `full` that will never
    // leave `'idle'` would spin the card forever.
    if (resolved.thumb === 'failed' && (!fullLegRuns || resolved.full === 'failed')) {
      return 'error';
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
              {/* Two stacked layers, both absolutely filling the card, so
                  neither can move the other and the card's geometry is
                  content-independent. The thumb NEVER unmounts once mounted:
                  dropping it at the swap releases the decoded bitmap (Android)
                  or the background-image (web) and is the classic blank-frame
                  bug. It also stays fully opaque underneath, which is what
                  makes the cross-fade monotonic. */}
              {thumbUri !== null && imageKey !== null && previewState !== 'error' && (
                <View style={styles.imageStack}>
                  <Image
                    key={`${imageKey}-thumb`}
                    source={{ uri: thumbUri }}
                    style={styles.image}
                    resizeMode="contain"
                    accessibilityLabel={
                      fullIsShown
                        ? undefined
                        : translate('photos.previewLabel', { name: device.short })
                    }
                    onLoadStart={handleThumbLoadStart}
                    onLoad={handleThumbLoad}
                    onError={handleThumbError}
                  />
                  {showFullLayer && fullUri !== null && (
                    <Animated.View
                      style={[styles.stacked, { opacity: reveal }]}
                      pointerEvents="none"
                    >
                      <Image
                        key={`${imageKey}-full`}
                        source={{ uri: fullUri }}
                        style={styles.image}
                        resizeMode="contain"
                        accessibilityLabel={
                          fullIsShown
                            ? translate('photos.previewLabel', { name: device.short })
                            : undefined
                        }
                        onLoadStart={handleFullLoadStart}
                        onLoad={handleFullLoad}
                        onError={handleFullError}
                      />
                    </Animated.View>
                  )}
                </View>
              )}
              {/* Small corner badge, NOT the centred spinner: a picture is
                  already on screen and must not have a loading indicator in
                  front of it. Deliberately labelled with a DIFFERENT string
                  from `photos.loading`, whose disappearance the Maestro flow
                  uses as proof that a picture has landed. */}
              {previewState === 'thumbLoading' && (
                <View style={styles.badge} accessibilityLabel={translate('photos.loadingFull')}>
                  <ActivityIndicator size="small" />
                </View>
              )}
              {/* The full photo failed, but the preview is still up. Offer a
                  retry BESIDE the picture — never replacing it. */}
              {previewState === 'thumbOnly' && (
                <Pressable
                  style={styles.badge}
                  onPress={onRetryPreview}
                  accessibilityLabel={translate('photos.retryFullPhoto')}
                >
                  <Text style={[styles.retry, { color: t.primary }]}>
                    {translate('photos.retry')}
                  </Text>
                </Pressable>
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
  // Both layers fill this box, so the swap cannot shift or resize anything.
  // Written out rather than spreading StyleSheet.absoluteFill: RN 0.86 types
  // export only `absoluteFill`, and four literals are clearer than an import.
  imageStack: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  stacked: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  badge: {
    position: 'absolute',
    top: 8,
    right: 8,
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
});

export default PhotosScreen;
