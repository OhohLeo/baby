import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { SegmentedButtons, Text } from 'react-native-paper';
import type { IconSource } from 'react-native-paper/lib/typescript/components/Icon';
import type { Device, ConnectionMode } from '@/types/device';
import ConnectionFlowIcon from './ConnectionFlowIcon';
import { mapIcon } from '@/constants/icons';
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
 * Names the mode a glyph stands for. With the segment labels gone, the caption
 * built from this is the ONLY place the active mode is spelled out — and it is
 * not decoration: `SegmentedButtons` reports selection through
 * `accessibilityState.checked`, which react-native-web drops for its
 * `role="button"` segments, so without a written statement neither a screen
 * reader nor a test can tell which mode is live. It follows `shown`, so it
 * narrates the target while a switch runs.
 */
const MODE_LABEL: Record<
  ConnectionMode,
  'modeOff' | 'modeBluetooth' | 'modeWifiDirect' | 'modeWifiNetwork'
> = {
  off: 'modeOff',
  bluetooth: 'modeBluetooth',
  wifi_direct: 'modeWifiDirect',
  wifi_network: 'modeWifiNetwork',
};

/**
 * One glyph per mode. The segments carry NO text label — four of them with the
 * full mode names do not fit a phone, and the name of the active one is in the
 * caption below. `accessibilityLabel` still carries the name, so screen readers
 * and the e2e `getByLabel` selectors are unaffected.
 *
 * The two Wi-Fi modes need the composite icon: both are "Wi-Fi", and the only
 * thing telling them apart is which end joins which.
 */
const MODE_ICON: Record<ConnectionMode, IconSource> = {
  off: mapIcon('sleep'),
  bluetooth: mapIcon('bluetooth'),
  // The phone joins the camera's own hotspot — the network IS the camera.
  wifi_direct: ({ size, color }) => (
    <ConnectionFlowIcon from="wifi" to="photo_camera" size={size} color={color} />
  ),
  // The camera joins the household network and is reachable through it.
  wifi_network: ({ size, color }) => (
    <ConnectionFlowIcon from="photo_camera" to="wifi" size={size} color={color} />
  ),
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
 * have no BLE identity; and — on WEB only — Bluetooth is disabled while the
 * device is on Wi-Fi, because Web Bluetooth cannot reconnect by address to
 * complete the switch (the mobile app can, so it is unaffected). These use the
 * disabled+hint treatment, not hiding, because Bluetooth is a core mode the
 * user must still see.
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
  // Web only: a Wi-Fi → Bluetooth switch cannot be completed in the browser.
  // Web Bluetooth has no reconnect-by-address (unlike the mobile app's
  // react-native-ble-plx), so once the device is on Wi-Fi and BLE was torn
  // down, the page cannot re-open the GATT link the switch needs — it would
  // just fail after the firmware's 30 s window. Offer it disabled with an
  // explanation rather than letting it fail silently. Native is unaffected.
  const bluetoothFromWifiUnsupported = onWifi && Platform.OS === 'web';
  // Optimistic: show the target while the switch runs (Paper SegmentedButtons
  // would otherwise snap back mid-flight).
  const shown: ConnectionMode =
    switching && device.connectionSwitch ? device.connectionSwitch.target : mode;

  const onChange = (value: string) => {
    if (switching || value === mode) {
      return;
    }
    if (value === 'bluetooth' && (bluetoothLocked || bluetoothFromWifiUnsupported)) {
      return;
    }
    DISPATCH[value as ConnectionMode]?.(device, updateDevice);
  };

  // A Wi-Fi mode is offered when it is reachable from where the device is now:
  // from Bluetooth, either one; from Wi-Fi, only the one already in use.
  const showDirect = hotspotCapable && (!onWifi || mode === 'wifi_direct');
  const showNetwork = !onWifi || mode === 'wifi_network';

  // The accent is the mode's identity, so it is the same checked or not — the
  // selected segment is already distinguished by its container fill. Tying the
  // colour to selection instead would make "blue" mean "chosen" rather than
  // "Bluetooth".
  const accent = (color: string) => ({ checkedColor: color, uncheckedColor: color });

  const buttons = [
    {
      // Always offered while any link is alive: whatever the device is doing,
      // "stop and sleep" is reachable over the radio carrying this very screen.
      value: 'off',
      icon: MODE_ICON.off,
      ...accent(t.onSurfaceVar),
      disabled: switching || !canEdit,
      accessibilityLabel: translate('settings.modeOff'),
    },
    {
      value: 'bluetooth',
      icon: MODE_ICON.bluetooth,
      ...accent(t.bluetooth),
      disabled: switching || bluetoothLocked || bluetoothFromWifiUnsupported || !canEdit,
      accessibilityLabel: translate('settings.modeBluetooth'),
    },
    ...(showDirect
      ? [
          {
            value: 'wifi_direct',
            icon: MODE_ICON.wifi_direct,
            ...accent(t.wifi),
            disabled: switching || !canEdit,
            accessibilityLabel: translate('settings.modeWifiDirect'),
          },
        ]
      : []),
    ...(showNetwork
      ? [
          {
            value: 'wifi_network',
            icon: MODE_ICON.wifi_network,
            ...accent(t.wifi),
            disabled: switching || !canEdit,
            accessibilityLabel: translate('settings.modeWifiNetwork'),
          },
        ]
      : []),
  ];

  return (
    <View style={styles.wrap}>
      {/* No standing explanation of the four modes: it was a six-line paragraph
          above a control the user had already understood, pushing everything
          below it off the screen. The caption names the live mode; the hints
          below appear only when an option is missing, which is the one thing
          the icons genuinely cannot say. */}
      <SegmentedButtons value={shown} onValueChange={onChange} buttons={buttons} />
      <Text style={[styles.current, { color: t.onSurface }]}>
        {translate(`settings.${MODE_LABEL[shown]}`)}
      </Text>
      {bluetoothLocked ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('settings.modeBluetoothUnavailable')}
        </Text>
      ) : null}
      {bluetoothFromWifiUnsupported ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('settings.modeBluetoothWebUnavailable')}
        </Text>
      ) : null}
      {/* Suppressed on web while on Wi-Fi: its advice ("switch to Bluetooth
          first") is impossible there — the hint above says why instead. */}
      {onWifi && !bluetoothFromWifiUnsupported ? (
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
  current: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    textAlign: 'center',
  },
});

export default ConnectionModePicker;
