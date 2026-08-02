import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SegmentedButtons, Text } from 'react-native-paper';
import type { Device, ProvisioningStrategy } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import * as ble from '@/services/ble';
import { putPrefs } from '@/services/http';
import { httpRetryDeviceHooks } from '@/utils/wifi-provisioning';

type ProvisioningStrategyPickerProps = {
  device: Device;
};

/**
 * Boot Wi-Fi policy (`rejoin_first` | `scan_first`). Prefers HTTP PUT /prefs
 * when the host can reach the device; otherwise BLE SET_PREF.
 */
const ProvisioningStrategyPicker: React.FC<ProvisioningStrategyPickerProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();
  const [saving, setSaving] = useState(false);
  // Optimistic selection so Paper SegmentedButtons don't snap back while the
  // BLE/HTTP write is in flight.
  const [pending, setPending] = useState<ProvisioningStrategy | null>(null);

  const value: ProvisioningStrategy = device.provisioningStrategy ?? 'rejoin_first';
  // Clear optimistic selection once device state catches up (render-time adjust;
  // avoids setState-in-effect cascading renders).
  if (pending != null && pending === value) {
    setPending(null);
  }
  const shown: ProvisioningStrategy = pending ?? value;

  const apply = useCallback(
    async (next: ProvisioningStrategy) => {
      if (next === shown || saving) {
        return;
      }
      setPending(next);
      setSaving(true);
      try {
        const retryHooks = httpRetryDeviceHooks(device.id, updateDevice);
        if (device.ip && device.wifiState === 'connected') {
          const prefs = await putPrefs(
            { provisioning_strategy: next },
            `http://${device.ip}`,
            retryHooks,
          );
          updateDevice(device.id, {
            provisioningStrategy: prefs.provisioning_strategy,
          });
        } else if (device.btState === 'connected') {
          await ble.setPref(device.id, next);
          updateDevice(device.id, { provisioningStrategy: next });
        } else {
          setPending(null);
        }
      } catch (err: unknown) {
        console.warn('ProvisioningStrategyPicker: save failed', { err });
        setPending(null);
        // HTTP path failed while device reports Wi-Fi — paint red glyph.
        if (device.ip && device.wifiState === 'connected') {
          updateDevice(device.id, { wifiState: 'error', httpRetrying: false });
        }
      } finally {
        setSaving(false);
      }
    },
    [device.btState, device.id, device.ip, device.wifiState, saving, shown, updateDevice],
  );

  const canEdit =
    (device.ip != null && device.wifiState === 'connected') || device.btState === 'connected';

  if (!canEdit) {
    return null;
  }

  return (
    <View style={styles.wrap}>
      <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
        {translate('wifi.provisioningStrategyHint')}
      </Text>
      <SegmentedButtons
        value={shown}
        onValueChange={(v) => {
          if (v === 'rejoin_first' || v === 'scan_first') {
            void apply(v);
          }
        }}
        buttons={[
          {
            value: 'rejoin_first',
            label: translate('wifi.rejoinFirst'),
            disabled: saving,
            accessibilityLabel: translate('wifi.rejoinFirst'),
          },
          {
            value: 'scan_first',
            label: translate('wifi.scanFirst'),
            disabled: saving,
            accessibilityLabel: translate('wifi.scanFirst'),
          },
        ]}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    gap: 10,
    marginBottom: 16,
  },
  hint: {
    fontSize: 14,
    lineHeight: 20,
  },
});

export default ProvisioningStrategyPicker;
