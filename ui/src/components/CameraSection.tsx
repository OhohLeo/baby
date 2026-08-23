import React, { useEffect } from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import type { Device } from '@/types/device';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useCameraSettings } from '@/hooks/useCameraSettings';
import {
  DEFAULT_CAMERA_SETTINGS,
  EXPOSURE_BIASES,
  LIGHT_FREQUENCIES,
  LOW_LIGHT_MODES,
  ORIENTATIONS,
  type CameraSettings,
} from '@/utils/camera-settings';
import M3Card from './M3Card';
import InfoRow from './InfoRow';
import CameraSettingRow from './CameraSettingRow';

type CameraSectionProps = {
  device: Device;
};

/**
 * Settings "Camera" section: the four controls the device exposes, plus the
 * read-only facts about the fitted sensor.
 *
 * Four settings and no more, deliberately. The camera can be told a great deal
 * more than this, but almost none of it improves a photo — the sensor's own
 * exposure and white balance are better than any fixed value we could ship, and
 * most of what a "camera settings" panel usually offers either does nothing on
 * one of the supported sensors or actively makes pictures worse. What is here
 * is the set whose right value genuinely depends on where the device is or how
 * it is mounted, which is the part the device cannot work out for itself.
 *
 * Every control is described by its RESULT, never by the camera: "indoor light"
 * rather than a banding filter, "brighter/darker" rather than an AE level. The
 * device does the mapping to whatever registers the fitted sensor needs, which
 * differ between sensors for the same user-visible setting.
 */
const CameraSection: React.FC<CameraSectionProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { settings, status, update, refresh } = useCameraSettings(device);

  // Read once when the panel appears. The cached copy paints immediately so
  // this is never a spinner; the device's answer replaces it.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const current: CameraSettings = settings ?? DEFAULT_CAMERA_SETTINGS;
  const busy = status === 'saving' || status === 'loading';

  return (
    <M3Card style={styles.sectionCard} contentStyle={styles.content}>
      <CameraSettingRow
        label={translate('settings.cameraLightFrequency')}
        value={current.light_frequency}
        disabled={busy}
        onChange={(value) =>
          void update('light_frequency', value as CameraSettings['light_frequency'])
        }
        options={LIGHT_FREQUENCIES.map((value) => ({
          value,
          label: translate(`settings.cameraLightFrequency_${value}`),
        }))}
      />

      <CameraSettingRow
        label={translate('settings.cameraExposureBias')}
        value={String(current.exposure_bias)}
        disabled={busy}
        onChange={(value) =>
          void update('exposure_bias', Number(value) as CameraSettings['exposure_bias'])
        }
        // Signed labels: "+1" reads as a nudge, "1" reads as a level.
        options={EXPOSURE_BIASES.map((value) => ({
          value: String(value),
          label: value > 0 ? `+${value}` : String(value),
        }))}
      />

      <CameraSettingRow
        label={translate('settings.cameraLowLight')}
        value={current.low_light}
        disabled={busy}
        onChange={(value) => void update('low_light', value as CameraSettings['low_light'])}
        options={LOW_LIGHT_MODES.map((value) => ({
          value,
          label: translate(`settings.cameraLowLight_${value}`),
        }))}
      />

      <CameraSettingRow
        label={translate('settings.cameraOrientation')}
        value={current.orientation}
        disabled={busy}
        onChange={(value) => void update('orientation', value as CameraSettings['orientation'])}
        options={ORIENTATIONS.map((value) => ({
          value,
          label: translate(`settings.cameraOrientation_${value}`),
        }))}
      />

      {/* Failure is surfaced, never silent. A rejected write means the device
          refused the value and changed NOTHING — the controls above still show
          what is actually in force, so there is no stuck optimistic state to
          undo. */}
      {status === 'rejected' ? (
        <Text style={[styles.hint, { color: t.error }]}>
          {translate('settings.cameraRejected')}
        </Text>
      ) : null}
      {status === 'unreachable' ? (
        <Text style={[styles.hint, { color: t.error }]}>
          {translate('settings.cameraUnreachable')}
        </Text>
      ) : null}

      {settings !== undefined ? (
        <View style={styles.facts}>
          <InfoRow
            icon="photo_camera"
            label={translate('settings.cameraSensor')}
            value={settings.sensor}
          />
          {settings.resolution !== undefined ? (
            <InfoRow
              icon="aspect_ratio"
              label={translate('settings.cameraResolution')}
              value={settings.resolution}
            />
          ) : null}
        </View>
      ) : null}
    </M3Card>
  );
};

const styles = StyleSheet.create({
  sectionCard: {
    marginBottom: 8,
  },
  content: {
    gap: 16,
  },
  hint: {
    fontSize: 12,
  },
  facts: {
    gap: 4,
  },
});

export default CameraSection;
