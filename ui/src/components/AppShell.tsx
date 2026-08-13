import React, { useState } from 'react';
import { View, StyleSheet, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { DevicesProvider } from '@/contexts/DevicesContext';
import { useDevices } from '@/hooks/use-devices';
import { useNotificationsStore } from '@/stores/notifications-store';
import NavRail from './NavRail';
import DevicesSheet from './DevicesSheet';
import DeviceBleSession from './DeviceBleSession';
import NotificationBell from './NotificationBell';
import NotificationCenter from './NotificationCenter';

type AppShellProps = {
  children: React.ReactNode;
};

const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const t = useThemeTokens();
  const insets = useSafeAreaInsets();
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [centerOpen, setCenterOpen] = useState(false);
  const markAllRead = useNotificationsStore((state) => state.markAllRead);
  const hasNotifications = useNotificationsStore((state) => state.items.length > 0);
  const { devices, selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice } =
    useDevices();

  const topInset = Platform.OS !== 'web' ? insets.top : 0;
  const mainStyle = [styles.main, { paddingTop: topInset }];

  // The bell and the panel only exist while there is something to show. Clearing
  // the last notification from an open panel unmounts it with `centerOpen` still
  // true, so the next notification would pop the panel open on its own — and
  // unread, since `markAllRead` only runs on an explicit toggle. Adjusted during
  // render rather than in an effect (https://react.dev/learn/you-might-not-need-an-effect)
  // so the panel never renders open against an empty list.
  const [hadNotifications, setHadNotifications] = useState(hasNotifications);
  if (hadNotifications !== hasNotifications) {
    setHadNotifications(hasNotifications);
    if (!hasNotifications) {
      setCenterOpen(false);
    }
  }

  const handleToggleCenter = () => {
    setCenterOpen((open) => {
      const next = !open;
      if (next) {
        markAllRead();
      }
      return next;
    });
  };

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
          connectionMode INSIDE DeviceBleSession (Wi-Fi mode mounts no BLE session, but
          the SoftAP join/poll session must stay mounted for Wi-Fi-via-hotspot). */}
      {devices
        .filter((device) => device.transport === 'bluetooth')
        .map((device) => (
          <DeviceBleSession key={device.id} device={device} updateDevice={updateDevice} />
        ))}
      <View style={[styles.root, { backgroundColor: t.bg }]}>
        <NavRail devicesOpen={devicesOpen} onDevicesPress={() => setDevicesOpen(true)} />
        <View style={mainStyle}>
          {hasNotifications && (
            <View style={styles.notifAnchor}>
              <NotificationBell open={centerOpen} onPress={handleToggleCenter} />
              <NotificationCenter visible={centerOpen} onClose={() => setCenterOpen(false)} />
            </View>
          )}
          {children}
        </View>
        <DevicesSheet visible={devicesOpen} onClose={() => setDevicesOpen(false)} />
      </View>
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
  notifAnchor: {
    position: 'absolute',
    top: 8,
    right: 12,
    zIndex: 30,
    alignItems: 'flex-end',
    overflow: 'visible',
  },
});

export default AppShell;
