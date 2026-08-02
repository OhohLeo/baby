import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import AppBar from '@/components/AppBar';
import M3Card from '@/components/M3Card';
import { PHOTO_CAPTURE_TIMEOUT_MS } from '@/constants/ble';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import * as ble from '@/services/ble';
import { selectLatestPhotoId, usePhotosStore } from '@/stores/photos-store';
import { PHOTO_PREVIEW_TIMEOUT_MS, photoUrl } from '@/utils/photos';

type PreviewState = 'empty' | 'needsWifi' | 'loading' | 'photo' | 'error';

const PhotosScreen = () => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { devices, selectedDevice, openDevices } = useDevicesPanel();
  const device = selectedDevice ?? devices[0] ?? null;

  const latestId = usePhotosStore((state) =>
    device ? selectLatestPhotoId(state, device.id) : undefined,
  );

  const canCapture = device?.btState === 'connected';
  const canPreview = device?.ip != null && device.wifiState === 'connected';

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

  const imageKey = latestId !== undefined && canPreview ? `${latestId}-${imageNonce}` : null;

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

  useEffect(() => {
    if (!device || device.btState !== 'connected') {
      photoSubRef.current?.remove();
      photoSubRef.current = null;
      return;
    }

    const sub = ble.subscribePhotoEvents(device.id, {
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
      clearCaptureTimer();
      clearPreviewTimer();
    };
  }, [device, finishCapture, clearCaptureTimer, clearPreviewTimer]);

  const resolvedPreview =
    imageKey !== null && previewStatus?.key === imageKey ? previewStatus.status : null;

  const previewState: PreviewState = (() => {
    if (latestId === undefined) {
      return 'empty';
    }
    if (!canPreview) {
      return 'needsWifi';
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
    device && latestId !== undefined && canPreview
      ? photoUrl(`http://${device.ip}`, latestId)
      : null;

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
          <M3Card elevated style={styles.card} contentStyle={styles.previewCard}>
            {previewState === 'empty' && (
              <Text style={[styles.body, { color: t.onSurfaceVar }]}>
                {translate('photos.empty')}
              </Text>
            )}
            {previewState === 'needsWifi' && (
              <Text style={[styles.body, { color: t.onSurfaceVar }]}>
                {translate('photos.needsWifi')}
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
                <Pressable onPress={onRetryPreview} accessibilityLabel={translate('photos.retry')}>
                  <Text style={[styles.retry, { color: t.primary }]}>
                    {translate('photos.retry')}
                  </Text>
                </Pressable>
              </View>
            )}
            {imageUri !== null && imageKey !== null && previewState !== 'error' && (
              <Image
                key={imageKey}
                source={{ uri: imageUri }}
                style={[styles.image, previewState === 'loading' && styles.imageHidden]}
                resizeMode="contain"
                accessibilityLabel={translate('photos.previewLabel', { name: device.short })}
                onLoadStart={() => {
                  setPreviewStatus({ key: imageKey, status: 'loading' });
                  clearPreviewTimer();
                  previewTimerRef.current = setTimeout(() => {
                    setPreviewStatus({ key: imageKey, status: 'error' });
                  }, PHOTO_PREVIEW_TIMEOUT_MS);
                }}
                onLoad={() => {
                  clearPreviewTimer();
                  setPreviewStatus({ key: imageKey, status: 'ok' });
                }}
                onError={() => {
                  clearPreviewTimer();
                  setPreviewStatus({ key: imageKey, status: 'error' });
                }}
              />
            )}
          </M3Card>

          {captureFailed && (
            <Text style={[styles.fail, { color: t.error }]}>
              {translate('photos.captureFailed')}
            </Text>
          )}

          {!canCapture && (
            <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
              {translate('photos.needsBle')}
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
