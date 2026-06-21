import React, { useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useThemePreference } from '@/hooks/use-theme-preference';
import NavRail from './NavRail';
import DevicesSheet from './DevicesSheet';

type AppShellProps = {
  children: React.ReactNode;
};

const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const t = useThemeTokens();
  const { isDark, setPreference } = useThemePreference();
  const [devicesOpen, setDevicesOpen] = useState(false);

  const handleToggleTheme = () => {
    setPreference(isDark ? 'light' : 'dark');
  };

  return (
    <View style={[styles.root, { backgroundColor: t.bg }]}>
      <NavRail
        devicesOpen={devicesOpen}
        onDevicesPress={() => setDevicesOpen(true)}
        onToggleTheme={handleToggleTheme}
      />
      <View style={styles.main}>{children}</View>
      <DevicesSheet visible={devicesOpen} onClose={() => setDevicesOpen(false)} />
    </View>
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
