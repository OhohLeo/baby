import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useThemePreference } from '@/hooks/use-theme-preference';
import { mapIcon } from '@/constants/icons';
import { createShadow } from '@/utils/shadow';

type NavRailProps = {
  devicesOpen: boolean;
  onDevicesPress: () => void;
  onToggleTheme: () => void;
};

const NavRail: React.FC<NavRailProps> = ({ devicesOpen, onDevicesPress, onToggleTheme }) => {
  const t = useThemeTokens();
  const { isDark } = useThemePreference();
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[
        styles.rail,
        {
          backgroundColor: t.railBg,
          paddingTop: insets.top + 14,
          paddingBottom: insets.bottom + 12,
        },
      ]}
    >
      <Pressable
        onPress={onDevicesPress}
        style={[
          styles.fab,
          { backgroundColor: t.primary },
          devicesOpen &&
            createShadow(`0 0 0 3px ${t.secCont}`, {
              color: t.secCont,
              offset: { width: 0, height: 0 },
              opacity: 1,
              radius: 3,
              elevation: 0,
            }),
        ]}
        accessibilityLabel="Devices"
      >
        <Icon source={mapIcon('settings_remote')} size={22} color={t.onPrimary} />
        <View style={[styles.fabBadge, { backgroundColor: t.surface, borderColor: t.railBg }]}>
          <Icon source={mapIcon('unfold_more')} size={13} color={t.onSurfaceVar} />
        </View>
      </Pressable>

      <View style={styles.navItems}>
        <Pressable style={styles.navItem} accessibilityLabel="Settings">
          <View style={[styles.navIndicator, { backgroundColor: t.secCont }]}>
            <Icon source={mapIcon('settings')} size={22} color={t.onSecCont} />
          </View>
          <Text style={[styles.navLabel, { color: t.onSurface }]}>Settings</Text>
        </Pressable>
      </View>

      <Pressable
        onPress={onToggleTheme}
        style={styles.themeButton}
        accessibilityLabel="Toggle theme"
      >
        <Icon
          source={mapIcon(isDark ? 'light_mode' : 'dark_mode')}
          size={22}
          color={t.onSurfaceVar}
        />
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  rail: {
    width: 84,
    alignItems: 'center',
    gap: 4,
  },
  fab: {
    width: 48,
    height: 48,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  fabBadge: {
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
  navItems: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
    gap: 2,
  },
  navItem: {
    width: '100%',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
  },
  navIndicator: {
    width: 56,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  themeButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default NavRail;
