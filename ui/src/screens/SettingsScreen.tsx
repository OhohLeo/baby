import React from 'react';
import { ScrollView, StyleSheet, Linking, Platform, Pressable, View } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import Constants from 'expo-constants';
import AppBar from '@/components/AppBar';
import SectionLabel from '@/components/SectionLabel';
import DeviceCard from '@/components/DeviceCard';
import M3Card from '@/components/M3Card';
import InfoRow from '@/components/InfoRow';
import PermissionBanner from '@/components/PermissionBanner';
import LogsSection from '@/components/LogsSection';
import WifiSetup from '@/components/WifiSetup';
import EnergyModePicker from '@/components/EnergyModePicker';
import ProvisioningStrategyPicker from '@/components/ProvisioningStrategyPicker';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { usePermissions } from '@/hooks/use-permissions';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useNotificationsStore } from '@/stores/notifications-store';
import { mapIcon } from '@/constants/icons';
import type { NotifyPayload } from '@/types/notification';
import { energyModeOf } from '@/utils/device-helpers';
import { deviceNeedsWifiProvisioning } from '@/utils/wifi-provisioning';

const SettingsScreen = () => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { devices, selectedDevice, openDevices } = useDevicesPanel();
  const { hasPermissions, requestPermissions } = usePermissions();
  const push = useNotificationsStore((state) => state.push);

  const device = selectedDevice ?? devices[0] ?? null;

  // Device-side TRANSPORT: gates provisioning; SoftAP vs Station is chosen
  // inside WifiSetup.
  const needsWifiSetup = device != null && deviceNeedsWifiProvisioning(device);

  // Mirror the picker's own mode-keyed canEdit gate (exclusive-energy-modes):
  // High edits over HTTP, Low over BLE — never "whichever link is up".
  const deviceIsHigh = device != null && energyModeOf(device) === 'high';
  const showProvisioningStrategy =
    device != null &&
    (deviceIsHigh
      ? device.ip != null && device.wifiState === 'connected'
      : device.btState === 'connected');

  const handleNotify = ({ kind, message }: NotifyPayload) => {
    push(kind, message);
  };

  const openAppSettings = () => {
    if (Platform.OS === 'ios') {
      Linking.openURL('app-settings:');
    } else {
      Linking.openSettings();
    }
  };

  const appVersion = Constants.expoConfig?.version ?? '1.0.0';

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: t.bg }]}
      contentContainerStyle={styles.content}
    >
      <PermissionBanner
        visible={!hasPermissions}
        onGrant={requestPermissions}
        onOpenSettings={openAppSettings}
      />

      <AppBar title={translate('common.settings')} />

      <SectionLabel>{translate('settings.selectedDevice')}</SectionLabel>
      {device ? (
        <DeviceCard device={device} />
      ) : (
        <M3Card elevated style={styles.emptyCard} contentStyle={styles.emptyContent}>
          <View style={styles.emptyRow}>
            <Pressable
              onPress={openDevices}
              style={[styles.devicesButton, { backgroundColor: t.primary }]}
              accessibilityLabel={translate('nav.openDevices')}
            >
              <Icon source={mapIcon('settings_remote')} size={22} color={t.onPrimary} />
              <View
                style={[
                  styles.devicesButtonBadge,
                  { backgroundColor: t.surface, borderColor: t.primary },
                ]}
              >
                <Icon source={mapIcon('unfold_more')} size={13} color={t.onSurfaceVar} />
              </View>
            </Pressable>
            <View style={styles.emptyText}>
              <Text style={[styles.emptyTitle, { color: t.onSurface }]}>
                {translate('settings.noDeviceSelected')}
              </Text>
              <Text style={[styles.emptyBody, { color: t.onSurfaceVar }]}>
                {translate('settings.openDevicesHint')}
              </Text>
            </View>
          </View>
        </M3Card>
      )}

      {device ? (
        <>
          <SectionLabel>{translate('settings.energyMode')}</SectionLabel>
          <EnergyModePicker device={device} />
        </>
      ) : null}

      {needsWifiSetup && device ? (
        <>
          <SectionLabel>{translate('wifi.setUp')}</SectionLabel>
          <Text style={[styles.wifiHint, { color: t.onSurfaceVar }]}>
            {translate('wifi.setUpHint')}
          </Text>
          <WifiSetup device={device} onNotify={handleNotify} />
        </>
      ) : null}

      {showProvisioningStrategy && device ? (
        <>
          <SectionLabel>{translate('wifi.provisioningStrategy')}</SectionLabel>
          <ProvisioningStrategyPicker device={device} />
        </>
      ) : null}

      {device?.paired ? (
        <>
          <SectionLabel>{translate('logs.sectionTitle')}</SectionLabel>
          <LogsSection device={device} />
        </>
      ) : null}

      <SectionLabel>{translate('common.about')}</SectionLabel>
      <M3Card style={styles.sectionCard}>
        <InfoRow icon="apps" label={translate('settings.appVersion')} value={appVersion} />
      </M3Card>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 40,
  },
  emptyCard: {
    marginBottom: 18,
  },
  emptyContent: {
    padding: 20,
  },
  emptyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  emptyText: {
    flex: 1,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '500',
  },
  emptyBody: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
  },
  devicesButton: {
    width: 48,
    height: 48,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  devicesButtonBadge: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 19,
    height: 19,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  sectionCard: {
    marginBottom: 16,
  },
  wifiHint: {
    marginTop: -4,
    marginBottom: 12,
    fontSize: 14,
    lineHeight: 20,
  },
});

export default SettingsScreen;
