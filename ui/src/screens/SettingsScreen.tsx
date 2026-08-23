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
import CameraSection from '@/components/CameraSection';
import LanguageSection from '@/components/LanguageSection';
import ConnectionModePicker from '@/components/ConnectionModePicker';
import ConnectionModal from '@/components/ConnectionModal';
import ConnectionDetails from '@/components/ConnectionDetails';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { usePermissions } from '@/hooks/use-permissions';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useNotificationsStore } from '@/stores/notifications-store';
import { mapIcon } from '@/constants/icons';
import type { NotifyPayload } from '@/types/notification';
import { connectionModeOf, isDeviceReachable, isWifiMode } from '@/utils/device-helpers';

const SettingsScreen = () => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { devices, selectedDevice, openDevices } = useDevicesPanel();
  const { hasPermissions, requestPermissions } = usePermissions();
  const push = useNotificationsStore((state) => state.push);

  const device = selectedDevice ?? devices[0] ?? null;

  // The details section reports an ESTABLISHED connection, so it appears only
  // once one is — otherwise its rows would be a list of blanks.
  const showConnection = device != null && isDeviceReachable(device);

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
          <SectionLabel>{translate('settings.connectionMode')}</SectionLabel>
          <ConnectionModePicker device={device} />
          {/* Establishing the connection happens here and nowhere else — the
              modal opens off the `connectionSwitch` marker the picker's dispatch
              creates, so there is no second entry point to keep in sync. */}
          <ConnectionModal device={device} onNotify={handleNotify} />
        </>
      ) : null}

      {showConnection && device ? (
        <>
          <SectionLabel>
            {translate(isWifiMode(connectionModeOf(device)) ? 'common.wifi' : 'common.bluetooth')}
          </SectionLabel>
          <ConnectionDetails device={device} />
        </>
      ) : null}

      {device?.paired ? (
        <>
          <SectionLabel>{translate('logs.sectionTitle')}</SectionLabel>
          <LogsSection device={device} />
        </>
      ) : null}

      {/* Camera settings are device-specific, so they sit above the app
          preferences below — and below Logs, because they are a thing you set
          once for where the device lives rather than something you reach for
          each session.
          
          REACHABLE-only, not paired-only. The panel reads from the device, so
          it needs a live link — but EITHER link will do: the settings have
          full parity over BLE (GET_CAM/SET_CAM:) and HTTP (GET/PUT /camera).
          `paired` is BLE-pairing state and `connectionModeWifiUpdate` sets it
          false on every Wi-Fi bring-up, so gating on it hid this panel exactly
          when HTTP became available. Logs above genuinely IS BLE-only and
          keeps `paired`. */}
      {showConnection && device ? (
        <>
          <SectionLabel>{translate('settings.camera')}</SectionLabel>
          <CameraSection device={device} />
        </>
      ) : null}

      {/* App preferences, below everything device-specific: they apply whether
          or not a device is selected, so they must not sit above the sections
          that only exist when one is. */}
      <SectionLabel>{translate('settings.language')}</SectionLabel>
      <LanguageSection />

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
});

export default SettingsScreen;
