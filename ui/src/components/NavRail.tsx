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
import NotificationBell from './NotificationBell';
import NotificationCenter from './NotificationCenter';
import LogFeedButton from './LogFeedButton';
import LogCenter from './LogCenter';

type NavRailProps = {
  devicesOpen: boolean;
  onDevicesPress: () => void;
  /**
   * Notification state stays owned by `AppShell` — it also owns the
   * mark-all-read and empties-while-open rules, which have nothing to do with
   * the rail. The rail only places the button and its panel.
   */
  notificationsOpen: boolean;
  onNotificationsPress: () => void;
  onNotificationsClose: () => void;
  /** The bell exists only once there is something to show. */
  hasNotifications: boolean;
  logsOpen: boolean;
  onLogsPress: () => void;
  onLogsClose: () => void;
  /** The log entry exists only while streaming is on (enabled from Settings). */
  hasLogStream: boolean;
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

const NavRail: React.FC<NavRailProps> = ({
  devicesOpen,
  onDevicesPress,
  notificationsOpen,
  onNotificationsPress,
  onNotificationsClose,
  hasNotifications,
  logsOpen,
  onLogsPress,
  onLogsClose,
  hasLogStream,
}) => {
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

      {/* Log feed sits below the bell and above the language toggle, and only
          exists while streaming is on — which is togglable from Settings alone
          (`LogsSection`); this entry reads, it never starts or stops. */}
      {hasLogStream && (
        <View style={styles.popoverAnchor}>
          <LogFeedButton open={logsOpen} onPress={onLogsPress} />
          <LogCenter visible={logsOpen} onClose={onLogsClose} />
        </View>
      )}

      {/* Above the language toggle, and anchored `relative` so the panel can
          open to the right of the rail rather than under an 84px column. */}
      {hasNotifications && (
        <View style={styles.popoverAnchor}>
          <NotificationBell open={notificationsOpen} onPress={onNotificationsPress} />
          <NotificationCenter visible={notificationsOpen} onClose={onNotificationsClose} />
        </View>
      )}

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
    // The rail paints over the main content column, so a panel opening out of
    // it is not clipped by (or hidden behind) the screen beside it.
    zIndex: 40,
  },
  popoverAnchor: {
    position: 'relative',
    alignItems: 'center',
    overflow: 'visible',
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
