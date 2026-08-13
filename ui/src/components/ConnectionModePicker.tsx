import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SegmentedButtons, Text } from 'react-native-paper';
import type { Device, ConnectionMode } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { switchToWifi, switchToBluetooth } from '@/services/transport-switch';
import { connectionModeOf, isDeviceReachable } from '@/utils/device-helpers';

type ConnectionModePickerProps = {
  device: Device;
};

/**
 * Exclusive connection mode control (feature: exclusive-energy-modes). Pure render
 * + dispatch: Bluetooth = BLE-only, Wi-Fi = HTTP-only, and the switch itself is
 * orchestrated by `services/transport-switch.ts`.
 *
 * Deliberately owns NO progress or failure UI. Everything about establishing
 * the connection — the step list, errors, the hotspot choices and the manual
 * Wi-Fi form — lives in `ConnectionModal`, which opens off the same
 * `device.connectionSwitch` marker this dispatch creates. Settings previously
 * narrated a switch in three places at once (this component's spinner row, the
 * device card's blinking glyph, and a separate "Set up Wi-Fi" section); now it
 * narrates it in one.
 *
 * - Both segments are disabled mid-switch (re-entrancy guard — mirrors the
 *   firmware's 409) and when the device is unreachable on every channel.
 * - Bluetooth mode is permanently disabled for Wi-Fi-added devices (no BLE identity).
 */
const ConnectionModePicker: React.FC<ConnectionModePickerProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();

  const mode: ConnectionMode = connectionModeOf(device);
  const switching = device.connectionSwitch?.state === 'switching';
  const bluetoothLocked = device.transport === 'wifi';
  const canEdit = isDeviceReachable(device);
  // Optimistic: show the target while the switch runs (Paper SegmentedButtons
  // would otherwise snap back mid-flight).
  const shown: ConnectionMode =
    switching && device.connectionSwitch ? device.connectionSwitch.target : mode;

  const onChange = (value: string) => {
    if (switching || value === mode) {
      return;
    }
    if (value === 'bluetooth' && !bluetoothLocked) {
      void switchToBluetooth(device, { updateDevice });
      return;
    }
    if (value === 'wifi') {
      void switchToWifi(device, { updateDevice });
    }
  };

  return (
    <View style={styles.wrap}>
      <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
        {translate('settings.connectionModeHint')}
      </Text>
      <SegmentedButtons
        value={shown}
        onValueChange={onChange}
        buttons={[
          {
            value: 'bluetooth',
            label: translate('settings.modeBluetooth'),
            disabled: switching || bluetoothLocked || !canEdit,
            accessibilityLabel: translate('settings.modeBluetooth'),
          },
          {
            value: 'wifi',
            label: translate('settings.modeWifi'),
            disabled: switching || !canEdit,
            accessibilityLabel: translate('settings.modeWifi'),
          },
        ]}
      />
      {bluetoothLocked ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('settings.modeBluetoothUnavailable')}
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

export default ConnectionModePicker;
