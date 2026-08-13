import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SegmentedButtons, Text } from 'react-native-paper';
import type { Device, ConnectionMode } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { isLocalNetworkJoinSupported } from '@/services/network-binding';
import {
  switchToBluetooth,
  switchToOff,
  switchToWifiDirect,
  switchToWifiNetwork,
} from '@/services/transport-switch';
import { connectionModeOf, isDeviceReachable, isWifiMode } from '@/utils/device-helpers';

type ConnectionModePickerProps = {
  device: Device;
};

type UpdateDevice = ReturnType<typeof useDevicesPanel>['updateDevice'];

/**
 * One dispatch per mode, so a new mode is a new entry rather than another
 * branch in an if-ladder.
 */
const DISPATCH: Record<ConnectionMode, (device: Device, updateDevice: UpdateDevice) => void> = {
  off: (device, updateDevice) => void switchToOff(device, { updateDevice }),
  bluetooth: (device, updateDevice) => void switchToBluetooth(device, { updateDevice }),
  wifi_direct: (device, updateDevice) => void switchToWifiDirect(device, { updateDevice }),
  wifi_network: (device, updateDevice) => void switchToWifiNetwork(device, { updateDevice }),
};

/**
 * Exclusive connection mode control. Pure render + dispatch: no connection =
 * deep sleep, Bluetooth = BLE-only, either Wi-Fi mode = HTTP-only, and the
 * switch itself is orchestrated by `services/transport-switch.ts`.
 *
 * Deliberately owns NO progress or failure UI. Everything about establishing
 * the connection — the step list, errors, the hotspot choices and the manual
 * Wi-Fi form — lives in `ConnectionModal`, which opens off the same
 * `device.connectionSwitch` marker this dispatch creates. Settings previously
 * narrated a switch in three places at once (this component's spinner row, the
 * device card's blinking glyph, and a separate "Set up Wi-Fi" section); now it
 * narrates it in one.
 *
 * WHICH OPTIONS EXIST IS DYNAMIC, and the ones that cannot work are HIDDEN
 * rather than disabled — a disabled control reads as "not yet", and these are
 * not reachable from here at all:
 *
 *  - **The other Wi-Fi mode, while on Wi-Fi.** Both Wi-Fi modes are entered by
 *    a BLE write (`START_AP` / `SWITCH:wifi`), and the exclusivity invariant
 *    means BLE is torn down while either is up. There is no channel left to ask
 *    with, so the route between them genuinely passes through Bluetooth — which
 *    the hint below says out loud, because an option that silently vanishes
 *    reads as a bug.
 *  - **Direct connection, where the app cannot join a hotspot itself** (web,
 *    iOS, Android < API 29). This predicate used to sit inside the switch
 *    orchestration, silently picking the route for the user; it is now the
 *    user's choice, and unavailability is stated instead of worked around.
 *
 * Beyond that: every segment is disabled mid-switch (re-entrancy guard —
 * mirrors the firmware's 409) and when the device is unreachable on every
 * channel; Bluetooth stays permanently disabled for Wi-Fi-added devices, which
 * have no BLE identity.
 *
 * Once the device is asleep every segment is disabled, because there is no
 * radio left to ask. Waking it is the devices sheet's job, not this picker's.
 */
const ConnectionModePicker: React.FC<ConnectionModePickerProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();

  const mode: ConnectionMode = connectionModeOf(device);
  const switching = device.connectionSwitch?.state === 'switching';
  const bluetoothLocked = device.transport === 'wifi';
  const canEdit = isDeviceReachable(device);
  const hotspotCapable = isLocalNetworkJoinSupported();
  const onWifi = isWifiMode(mode);
  // Optimistic: show the target while the switch runs (Paper SegmentedButtons
  // would otherwise snap back mid-flight).
  const shown: ConnectionMode =
    switching && device.connectionSwitch ? device.connectionSwitch.target : mode;

  const onChange = (value: string) => {
    if (switching || value === mode) {
      return;
    }
    if (value === 'bluetooth' && bluetoothLocked) {
      return;
    }
    DISPATCH[value as ConnectionMode]?.(device, updateDevice);
  };

  // A Wi-Fi mode is offered when it is reachable from where the device is now:
  // from Bluetooth, either one; from Wi-Fi, only the one already in use.
  const showDirect = hotspotCapable && (!onWifi || mode === 'wifi_direct');
  const showNetwork = !onWifi || mode === 'wifi_network';

  const buttons = [
    {
      // Always offered while any link is alive: whatever the device is doing,
      // "stop and sleep" is reachable over the radio carrying this very screen.
      value: 'off',
      label: translate('settings.modeOff'),
      disabled: switching || !canEdit,
      accessibilityLabel: translate('settings.modeOff'),
    },
    {
      value: 'bluetooth',
      label: translate('settings.modeBluetooth'),
      disabled: switching || bluetoothLocked || !canEdit,
      accessibilityLabel: translate('settings.modeBluetooth'),
    },
    ...(showDirect
      ? [
          {
            value: 'wifi_direct',
            label: translate('settings.modeWifiDirect'),
            disabled: switching || !canEdit,
            accessibilityLabel: translate('settings.modeWifiDirect'),
          },
        ]
      : []),
    ...(showNetwork
      ? [
          {
            value: 'wifi_network',
            label: translate('settings.modeWifiNetwork'),
            disabled: switching || !canEdit,
            accessibilityLabel: translate('settings.modeWifiNetwork'),
          },
        ]
      : []),
  ];

  return (
    <View style={styles.wrap}>
      <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
        {translate('settings.connectionModeHint')}
      </Text>
      <SegmentedButtons value={shown} onValueChange={onChange} buttons={buttons} />
      {bluetoothLocked ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('settings.modeBluetoothUnavailable')}
        </Text>
      ) : null}
      {onWifi ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('settings.modeWifiSwapHint')}
        </Text>
      ) : null}
      {!hotspotCapable ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('settings.modeWifiDirectUnavailable')}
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
