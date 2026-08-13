import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { usePathname, useRouter } from 'expo-router';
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

type NavItem = {
  key: 'photos' | 'settings';
  href: '/' | '/photos';
  labelKey: 'photos.title' | 'common.settings';
  icon: string;
};

const NAV_ITEMS: NavItem[] = [
  { key: 'photos', href: '/photos', labelKey: 'photos.title', icon: 'photo_camera' },
  { key: 'settings', href: '/', labelKey: 'common.settings', icon: 'settings' },
];

const NavRail: React.FC<NavRailProps> = ({ devicesOpen, onDevicesPress }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();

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
        {NAV_ITEMS.map((item) => {
          const active = item.key === 'photos' ? pathname.startsWith('/photos') : pathname === '/';
          return (
            <Pressable
              key={item.key}
              style={styles.navItem}
              onPress={() => {
                // `push` on the already-active item stacks a duplicate entry,
                // so Back walks through repeats of the same screen. Rail items
                // are top-level destinations: replace, and no-op when active.
                if (!active) {
                  router.replace(item.href);
                }
              }}
              accessibilityLabel={translate(item.labelKey)}
            >
              <View
                style={[
                  styles.navIndicator,
                  { backgroundColor: active ? t.secCont : 'transparent' },
                ]}
              >
                <Icon
                  source={mapIcon(item.icon)}
                  size={22}
                  color={active ? t.onSecCont : t.onSurfaceVar}
                />
              </View>
              <Text style={[styles.navLabel, { color: t.onSurface }]}>
                {translate(item.labelKey)}
              </Text>
            </Pressable>
          );
        })}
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
