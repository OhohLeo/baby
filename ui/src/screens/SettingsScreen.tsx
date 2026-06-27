import React, { useState } from 'react';
import { ScrollView, StyleSheet, Linking, Platform, Pressable, View } from 'react-native';
import { Text, Snackbar, Icon } from 'react-native-paper';
import { Link } from 'expo-router';
import Constants from 'expo-constants';
import AppBar from '@/components/AppBar';
import SectionLabel from '@/components/SectionLabel';
import DeviceCard from '@/components/DeviceCard';
import BleSection from '@/components/BleSection';
import WifiSection from '@/components/WifiSection';
import M3Card from '@/components/M3Card';
import InfoRow from '@/components/InfoRow';
import M3Divider from '@/components/M3Divider';
import PermissionBanner from '@/components/PermissionBanner';
import WifiCredentialsDialog from '@/components/WifiCredentialsDialog';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useConnection } from '@/hooks/use-connection';
import { usePermissions } from '@/hooks/use-permissions';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';
import { fetchHealth } from '@/services/http';

const SettingsScreen = () => {
  const t = useThemeTokens();
  const { devices, selectedDevice, updateDevice, openDevices } = useDevicesPanel();
  const { phase, error, connect, disconnect, clearLink, isLinkActive } = useConnection();
  const { hasPermissions, requestPermissions } = usePermissions();
  const [isConnecting, setIsConnecting] = useState(false);
  const [credentialsVisible, setCredentialsVisible] = useState(false);
  const [snackbar, setSnackbar] = useState('');

  const device = selectedDevice ?? devices[0] ?? null;
  const linkActive = device ? isLinkActive(device.id) : false;
  const activePhase = linkActive ? phase : null;

  const handleConnect = async () => {
    if (!device) return;
    if (device.ip) {
      setIsConnecting(true);
      try {
        const baseUrl = `http://${device.ip}`;
        const ok = await fetchHealth(baseUrl);
        if (ok) {
          updateDevice(device.id, { connected: true });
          setSnackbar(`Connected · ${device.short}`);
          return;
        }
      } catch {
      } finally {
        setIsConnecting(false);
      }
    }
    setCredentialsVisible(true);
  };

  const handleSubmitCredentials = async (ssid: string, password: string) => {
    if (!device) return;
    setCredentialsVisible(false);
    setIsConnecting(true);
    try {
      await connect(device, 'STA', ssid, password);
      updateDevice(device.id, { connected: true });
      setSnackbar(`Connected · ${device.short}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : (error ?? 'Connection failed');
      setSnackbar(message);
      console.error('Connection failed:', err);
    } finally {
      clearLink();
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (!device) return;
    await disconnect(device.id);
    updateDevice(device.id, { connected: false });
    setSnackbar(`Disconnected · ${device.short}`);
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
    <>
      <ScrollView
        style={[styles.container, { backgroundColor: t.bg }]}
        contentContainerStyle={styles.content}
      >
        <WifiCredentialsDialog
          visible={credentialsVisible}
          onDismiss={() => setCredentialsVisible(false)}
          onSubmit={handleSubmitCredentials}
        />

        <PermissionBanner
          visible={!hasPermissions}
          onGrant={requestPermissions}
          onOpenSettings={openAppSettings}
        />

        <AppBar title="Settings" />

        <SectionLabel>Selected device</SectionLabel>
        {device ? (
          <DeviceCard
            device={device}
            linkActive={linkActive}
            phase={activePhase}
            onConnect={handleConnect}
            onDisconnect={handleDisconnect}
            isConnecting={isConnecting}
          />
        ) : (
          <M3Card elevated style={styles.emptyCard} contentStyle={styles.emptyContent}>
            <View style={styles.emptyRow}>
              <Pressable
                onPress={openDevices}
                style={[styles.devicesButton, { backgroundColor: t.primary }]}
                accessibilityLabel="Open devices"
                testID="open-devices-button"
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
                <Text style={[styles.emptyTitle, { color: t.onSurface }]}>No device selected</Text>
                <Text style={[styles.emptyBody, { color: t.onSurfaceVar }]}>
                  Open Devices from the sidebar to add or select equipment.
                </Text>
              </View>
            </View>
          </M3Card>
        )}

        {device && (
          <>
            <SectionLabel>Bluetooth</SectionLabel>
            <BleSection device={device} linkActive={linkActive} phase={activePhase} />

            <SectionLabel>Wi-Fi</SectionLabel>
            <WifiSection device={device} linkActive={linkActive} phase={activePhase} />
          </>
        )}

        <SectionLabel>About</SectionLabel>
        <M3Card style={styles.sectionCard}>
          <InfoRow icon="apps" label="App version" value={appVersion} />
          <M3Divider inset={52} />
          <InfoRow icon="hub" label="Transport" value="BLE discovery · Wi-Fi link" />
          <M3Divider inset={52} />
          {device && (
            <Link
              href="/device-info"
              style={StyleSheet.flatten([styles.aboutLink, { color: t.primary }])}
            >
              Device firmware info →
            </Link>
          )}
        </M3Card>
      </ScrollView>

      <Snackbar visible={!!snackbar} onDismiss={() => setSnackbar('')} duration={3000}>
        {snackbar}
      </Snackbar>
    </>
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
  aboutLink: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    fontSize: 14,
    fontWeight: '500',
  },
});

export default SettingsScreen;
