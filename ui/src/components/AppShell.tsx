import React, { useState } from 'react';
import { View, StyleSheet, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { DevicesProvider } from '@/contexts/DevicesContext';
import { useDevices } from '@/hooks/use-devices';
import NavRail from './NavRail';
import DevicesSheet from './DevicesSheet';

type AppShellProps = {
  children: React.ReactNode;
};

const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const t = useThemeTokens();
  const insets = useSafeAreaInsets();
  const [devicesOpen, setDevicesOpen] = useState(false);
  const { devices, selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice } =
    useDevices();

  const mainStyle = [styles.main, { paddingTop: Platform.OS !== 'web' ? insets.top : 0 }];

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
      <View style={[styles.root, { backgroundColor: t.bg }]}>
        <NavRail devicesOpen={devicesOpen} onDevicesPress={() => setDevicesOpen(true)} />
        <View style={mainStyle}>{children}</View>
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
  },
});

export default AppShell;
