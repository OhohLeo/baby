import React from 'react';
import { View, StyleSheet, Pressable, Platform } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { createShadow } from '@/utils/shadow';
import ThemeToggle from './ThemeToggle';
import LocaleToggle from './LocaleToggle';

type NavRailProps = {
  devicesOpen: boolean;
  onDevicesPress: () => void;
};

const NavRail: React.FC<NavRailProps> = ({ devicesOpen, onDevicesPress }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const insets = useSafeAreaInsets();
  const router = useRouter();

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
      <View style={styles.navItems}>
        <Pressable style={styles.navItem} accessibilityLabel={translate('common.settings')}>
          <View style={[styles.navIndicator, { backgroundColor: t.secCont }]}>
            <Icon source={mapIcon('settings')} size={22} color={t.onSecCont} />
          </View>
          <Text style={[styles.navLabel, { color: t.onSurface }]}>
            {translate('common.settings')}
          </Text>
        </Pressable>

        {Platform.OS === 'android' && (
          <Pressable
            style={styles.navItem}
            accessibilityLabel="Connect"
            onPress={() => router.navigate('/connect')}
          >
            <View style={[styles.navIndicator, { backgroundColor: t.secCont }]}>
              <Icon source={mapIcon('bluetooth')} size={22} color={t.onSecCont} />
            </View>
            <Text style={[styles.navLabel, { color: t.onSurface }]}>Connect</Text>
          </Pressable>
        )}
      </View>

      <LocaleToggle />
      <ThemeToggle />

      <Pressable
        onPress={onDevicesPress}
        style={[
          styles.fab,
          { backgroundColor: t.primary },
          devicesOpen && createShadow(`0 0 0 3px ${t.secCont}`),
        ]}
        accessibilityLabel={translate('common.devices')}
      >
        <Icon source={mapIcon('settings_remote')} size={22} color={t.onPrimary} />
        <View style={[styles.fabBadge, { backgroundColor: t.surface, borderColor: t.railBg }]}>
          <Icon source={mapIcon('unfold_more')} size={13} color={t.onSurfaceVar} />
        </View>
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
});

export default NavRail;
