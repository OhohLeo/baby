import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SegmentedButtons, Text } from 'react-native-paper';
import type { Device, EnergyMode } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { switchToHigh, switchToLow } from '@/services/transport-switch';
import { energyModeOf, isDeviceReachable } from '@/utils/device-helpers';

type EnergyModePickerProps = {
  device: Device;
};

/**
 * Exclusive energy mode control (feature: exclusive-energy-modes). Pure render
 * + dispatch: Low = BLE-only, High = Wi-Fi/HTTP-only, and the switch itself is
 * orchestrated by `services/transport-switch.ts`.
 *
 * Deliberately owns NO progress or failure UI. Everything about establishing
 * the connection — the step list, errors, the hotspot choices and the manual
 * Wi-Fi form — lives in `ConnectionModal`, which opens off the same
 * `device.energySwitch` marker this dispatch creates. Settings previously
 * narrated a switch in three places at once (this component's spinner row, the
 * device card's blinking glyph, and a separate "Set up Wi-Fi" section); now it
 * narrates it in one.
 *
 * - Both segments are disabled mid-switch (re-entrancy guard — mirrors the
 *   firmware's 409) and when the device is unreachable on every channel.
 * - Low is permanently disabled for Wi-Fi-added devices (no BLE identity).
 */
const EnergyModePicker: React.FC<EnergyModePickerProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();

  const mode: EnergyMode = energyModeOf(device);
  const switching = device.energySwitch?.state === 'switching';
  const lowLocked = device.transport === 'wifi';
  const canEdit = isDeviceReachable(device);
  // Optimistic: show the target while the switch runs (Paper SegmentedButtons
  // would otherwise snap back mid-flight).
  const shown: EnergyMode = switching && device.energySwitch ? device.energySwitch.target : mode;

  const onChange = (value: string) => {
    if (switching || value === mode) {
      return;
    }
    if (value === 'low' && !lowLocked) {
      void switchToLow(device, { updateDevice });
      return;
    }
    if (value === 'high') {
      void switchToHigh(device, { updateDevice });
    }
  };

  return (
    <View style={styles.wrap}>
      <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
        {translate('settings.energyModeHint')}
      </Text>
      <SegmentedButtons
        value={shown}
        onValueChange={onChange}
        buttons={[
          {
            value: 'low',
            label: translate('settings.energyLow'),
            disabled: switching || lowLocked || !canEdit,
            accessibilityLabel: translate('settings.energyLow'),
          },
          {
            value: 'high',
            label: translate('settings.energyHigh'),
            disabled: switching || !canEdit,
            accessibilityLabel: translate('settings.energyHigh'),
          },
        ]}
      />
      {lowLocked ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('settings.energyLowUnavailable')}
        </Text>
      ) : null}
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

export default EnergyModePicker;
