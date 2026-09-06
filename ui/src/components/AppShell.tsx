import React, { useState } from 'react';
import { View, StyleSheet, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { DevicesProvider } from '@/contexts/DevicesContext';
import { LogStreamingProvider } from '@/contexts/LogStreamingContext';
import { useDevices } from '@/hooks/use-devices';
import { usePhotoSyncEngine } from '@/hooks/use-photo-sync';
import { useNotificationsStore } from '@/stores/notifications-store';
import { useLogsStore } from '@/stores/logs-store';
import NavRail from './NavRail';
import DevicesSheet from './DevicesSheet';
import DeviceBleSession from './DeviceBleSession';

type AppShellProps = {
  children: React.ReactNode;
};

const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const t = useThemeTokens();
  const insets = useSafeAreaInsets();
  const [devicesOpen, setDevicesOpen] = useState(false);
  const hasNotifications = useNotificationsStore((state) => state.items.length > 0);
  const hasLogStream = useLogsStore((state) => state.streamingDeviceId !== null);
  const { devices, selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice } =
    useDevices();

  const topInset = Platform.OS !== 'web' ? insets.top : 0;
  const mainStyle = [styles.main, { paddingTop: topInset }];

  // The device the log session belongs to. Resolved exactly as `SettingsScreen`
  // resolves the device it renders the streaming switch for — the switch and the
  // session it drives must never disagree about which device they mean.
  const logDevice = selectedDevice ?? devices[0] ?? null;

  // Mounted HERE, above the router, and not in the library screen: the archive
  // must keep filling while the user is on Settings, on the logs, or anywhere
  // else. Resolved to the same device the log session uses, for the same
  // reason — the two must never disagree about which device they mean.
  usePhotoSyncEngine(logDevice);

  // Both feeds are routed pages now, so the shell owns no open/close state for
  // them and no mark-read rules: each page marks its own on mount. The pair of
  // adjust-during-render guards that used to live here — closing a panel whose
  // rail button had just vanished — went with them. A page whose rail entry
  // disappears simply stays on screen and stays readable.

  return (
    <DevicesProvider
      value={{
        openDevices: () => setDevicesOpen(true),
        devices,
        selectedDevice,
        setSelectedDevice,
        addDevice,
        removeDevice,
        updateDevice,
      }}
    >
      {/* Heartbeat + GOING_TO_SLEEP for every bluetooth device — not only the
          selected tile — so idle PING keeps the link alive and sleep notices
          still land when another device is focused. The BLE half is gated on
          connectionMode INSIDE DeviceBleSession (Wi-Fi mode mounts no BLE session). */}
      {devices
        .filter((device) => device.transport === 'bluetooth')
        .map((device) => (
          <DeviceBleSession key={device.id} device={device} updateDevice={updateDevice} />
        ))}
      {/* Above the router, so walking from Settings to the Logs page neither
          stops the stream nor wipes the buffer the user went there to read. */}
      <LogStreamingProvider device={logDevice}>
        <View style={[styles.root, { backgroundColor: t.bg }]}>
          <NavRail
            devicesOpen={devicesOpen}
            onDevicesPress={() => setDevicesOpen(true)}
            hasNotifications={hasNotifications}
            hasLogStream={hasLogStream}
          />
          <View style={mainStyle}>{children}</View>
          <DevicesSheet visible={devicesOpen} onClose={() => setDevicesOpen(false)} />
        </View>
      </LogStreamingProvider>
    </DevicesProvider>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    flexDirection: 'row',
  },
  main: {
    flex: 1,
    position: 'relative',
  },
});

export default AppShell;
