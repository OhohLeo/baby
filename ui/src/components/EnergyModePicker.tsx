import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Button, Dialog, Portal, SegmentedButtons, Text } from 'react-native-paper';
import type { Device, EnergyMode } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { isLocalNetworkJoinSupported } from '@/services/network-binding';
import { switchToHigh, switchToLow } from '@/services/transport-switch';
import { energyModeOf } from '@/utils/device-helpers';

type EnergyModePickerProps = {
  device: Device;
};

/**
 * Exclusive energy mode control (feature: exclusive-energy-modes). Structure
 * cloned from `ProvisioningStrategyPicker`: Paper SegmentedButtons, optimistic
 * shown value (the switch target while one is in flight), canEdit gate.
 *
 * - Low = BLE-only, High = Wi-Fi/HTTP-only; the switch itself is orchestrated
 *   by `services/transport-switch.ts` and its progress lives on
 *   `device.energySwitch` (set by the BLE `SWITCHING:`/`SWITCH_FAILED:` tokens
 *   and by the orchestration), so this component is pure render + dispatch.
 * - Both segments are disabled mid-switch (re-entrancy guard — mirrors the
 *   firmware's 409) and when the device is unreachable on every channel.
 * - Low is permanently disabled for Wi-Fi-added devices (no BLE identity).
 * - A failed High switch on a hotspot-capable platform (Android ≥ API 29 via
 *   `isLocalNetworkJoinSupported()` — web and iOS are STA-only) opens the
 *   Retry hotspot / Use home Wi-Fi / Cancel dialog; every other failure is an
 *   inline error with dismiss, and re-selecting a segment retries.
 */
const EnergyModePicker: React.FC<EnergyModePickerProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();

  const mode: EnergyMode = energyModeOf(device);
  const switching = device.energySwitch?.state === 'switching';
  const failedTarget = device.energySwitch?.state === 'failed' ? device.energySwitch.target : null;
  const lowLocked = device.transport === 'wifi';
  const hotspotCapable = isLocalNetworkJoinSupported();
  const canEdit =
    device.btState === 'connected' || (device.ip != null && device.wifiState === 'connected');
  // Optimistic: show the target while the switch runs (Paper SegmentedButtons
  // would otherwise snap back mid-flight).
  const shown: EnergyMode = switching && device.energySwitch ? device.energySwitch.target : mode;

  const dismissFailure = () => {
    updateDevice(device.id, { energySwitch: undefined });
  };

  const startHigh = (preferHotspot: boolean) => {
    void switchToHigh(device, { updateDevice, preferHotspot });
  };

  const startLow = () => {
    void switchToLow(device, { updateDevice });
  };

  const onChange = (value: string) => {
    if (switching || value === mode) {
      return;
    }
    if (value === 'high') {
      startHigh(hotspotCapable);
    } else if (value === 'low' && !lowLocked) {
      startLow();
    }
  };

  const showHotspotDialog = failedTarget === 'high' && hotspotCapable;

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
      {switching && device.energySwitch ? (
        <View style={styles.row}>
          <ActivityIndicator size={16} color={t.primary} />
          <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
            {translate(
              device.energySwitch.target === 'high'
                ? 'settings.energySwitchingHigh'
                : 'settings.energySwitchingLow',
            )}
          </Text>
        </View>
      ) : null}
      {failedTarget !== null && !showHotspotDialog ? (
        <View style={styles.row}>
          <Text style={[styles.hint, styles.grow, { color: t.error }]}>
            {translate('settings.energySwitchFailed')}
          </Text>
          <Button
            mode="text"
            compact
            onPress={dismissFailure}
            accessibilityLabel={translate('common.ok')}
          >
            {translate('common.ok')}
          </Button>
        </View>
      ) : null}
      <Portal>
        <Dialog visible={showHotspotDialog} onDismiss={dismissFailure}>
          <Dialog.Title>{translate('settings.hotspotFailedTitle')}</Dialog.Title>
          <Dialog.Content>
            <Text style={{ color: t.onSurface }}>{translate('settings.hotspotFailedBody')}</Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={dismissFailure} accessibilityLabel={translate('common.cancel')}>
              {translate('common.cancel')}
            </Button>
            <Button
              onPress={() => startHigh(false)}
              accessibilityLabel={translate('settings.useHomeWifi')}
            >
              {translate('settings.useHomeWifi')}
            </Button>
            <Button
              onPress={() => startHigh(true)}
              accessibilityLabel={translate('settings.retryHotspot')}
            >
              {translate('settings.retryHotspot')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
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
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  grow: {
    flex: 1,
  },
});

export default EnergyModePicker;
