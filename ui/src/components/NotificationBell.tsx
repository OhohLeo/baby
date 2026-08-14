import React from 'react';
import { View, StyleSheet, Pressable, StyleProp, ViewStyle } from 'react-native';
import { Badge, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { iconButtonStyles } from '@/constants/icon-button';
import { selectUnreadCount, useNotificationsStore } from '@/stores/notifications-store';

type NotificationBellProps = {
  /** True while `/notifications` is the current route. */
  active: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
};

/**
 * Notification bell — a nav-rail button, so it takes the same shape as its
 * neighbours there (`ThemeToggle` / `LocaleToggle`): the shared 44x44
 * `iconButtonStyles.button`, no fill, a `style` prop for the rail to position
 * it. It used to float over the content area at 36x36 with a `surface2` fill,
 * which reads undersized and out of place in that row.
 *
 * It navigates to the `/notifications` page rather than opening a panel, so
 * `active` means "that page is showing" and is reported as `selected` — the
 * state a destination has, where a popover had `expanded`. The filled-vs-outline
 * glyph swap carries it visually, same as the theme toggle's sun/moon.
 */

const NotificationBell: React.FC<NotificationBellProps> = ({ active, onPress, style }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const unread = useNotificationsStore((state) => selectUnreadCount(state.items));

  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={translate('notifications.openLabel')}
      accessibilityState={{ selected: active }}
      style={[iconButtonStyles.button, style]}
    >
      <Icon
        source={mapIcon(active || unread > 0 ? 'notifications' : 'notifications_none')}
        size={22}
        color={active ? t.primary : t.onSurfaceVar}
      />
      {unread > 0 && (
        <View style={styles.badgeWrap} pointerEvents="none">
          <Badge size={16} style={[styles.badge, { backgroundColor: t.error }]}>
            {unread > 99 ? '99+' : unread}
          </Badge>
        </View>
      )}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  badgeWrap: {
    position: 'absolute',
    top: 2,
    right: 2,
  },
  badge: {
    color: '#ffffff',
  },
});

export default NotificationBell;
