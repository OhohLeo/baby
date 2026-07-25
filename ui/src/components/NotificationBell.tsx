import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Badge, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { selectUnreadCount, useNotificationsStore } from '@/stores/notifications-store';

type NotificationBellProps = {
  open: boolean;
  onPress: () => void;
};

const NotificationBell: React.FC<NotificationBellProps> = ({ open, onPress }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const unread = useNotificationsStore((state) => selectUnreadCount(state.items));

  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={translate('notifications.openLabel')}
      accessibilityState={{ expanded: open }}
      style={[styles.button, { backgroundColor: t.surface2 }]}
    >
      <Icon
        source={mapIcon(open || unread > 0 ? 'notifications' : 'notifications_none')}
        size={20}
        color={t.onSurfaceVar}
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
  button: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeWrap: {
    position: 'absolute',
    top: -2,
    right: -2,
  },
  badge: {
    color: '#ffffff',
  },
});

export default NotificationBell;
