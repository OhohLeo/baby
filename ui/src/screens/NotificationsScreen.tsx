import React, { useEffect } from 'react';
import { View, StyleSheet, Pressable, ScrollView } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useNotificationsStore } from '@/stores/notifications-store';
import type { AppNotification, NotificationKind } from '@/types/notification';
import { formatDateTime } from '@/utils/datetime';
import FeedPage from '@/components/FeedPage';

function kindIcon(kind: NotificationKind): string {
  switch (kind) {
    case 'connected':
      return 'bluetooth';
    case 'disconnected':
      return 'link_off';
    case 'connection_failed':
      return 'error';
    case 'sleeping':
      // Zzz / moon glyph — same `sleep` mapping used by ConnectionIcons.
      return 'sleep';
    case 'photo':
      return 'photo_camera';
  }
}

function kindColor(kind: NotificationKind, t: ReturnType<typeof useThemeTokens>): string {
  switch (kind) {
    case 'connected':
      return t.bluetooth;
    case 'disconnected':
      return t.onSurfaceVar;
    case 'connection_failed':
      return t.error;
    case 'sleeping':
      // Sleep is a passive end-of-session state — the same muted surface colour
      // as 'disconnected' keeps the page visually calm.
      return t.onSurfaceVar;
    case 'photo':
      return t.primary;
  }
}

/**
 * Connection-event feed, as a routed page (`/notifications`).
 *
 * A flat, newest-first list: the store already caps and orders it, and grouping
 * by kind would bury the thing the user opened it for (what just happened).
 * A `ScrollView` is enough here — the store keeps at most 50 items, unlike the
 * log feed's 999.
 */
const NotificationsScreen = () => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const items = useNotificationsStore((state) => state.items);
  const clear = useNotificationsStore((state) => state.clear);
  const remove = useNotificationsStore((state) => state.remove);
  const markAllRead = useNotificationsStore((state) => state.markAllRead);

  // Same rule as the log page: the badge means "arrived while you were not
  // looking", so it stays clear while this page is on screen. A notification
  // landing here is already in front of the user; counting it as unread on the
  // rail beside it would be counting something they can see.
  useEffect(() => {
    markAllRead();
  }, [markAllRead, items.length]);

  return (
    <FeedPage
      title={translate('notifications.title')}
      action={
        items.length > 0 ? { label: translate('notifications.clearAll'), onPress: clear } : null
      }
    >
      {items.length === 0 ? (
        <Text style={[styles.empty, { color: t.onSurfaceVar }]}>
          {translate('notifications.empty')}
        </Text>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled">
          {items.map((item) => (
            <NotificationRow key={item.id} item={item} onRemove={() => remove(item.id)} />
          ))}
        </ScrollView>
      )}
    </FeedPage>
  );
};

type RowProps = {
  item: AppNotification;
  onRemove: () => void;
};

const NotificationRow: React.FC<RowProps> = ({ item, onRemove }) => {
  const t = useThemeTokens();
  const { t: translate, locale } = useLocale();
  const color = kindColor(item.kind, t);

  return (
    // No divider: rows stack inside the card, the way `SettingsScreen` stacks
    // `InfoRow`s. Unread is carried by the surface tint alone.
    <View style={[styles.row, { backgroundColor: item.read ? 'transparent' : t.surface2 }]}>
      <View style={[styles.kindDot, { backgroundColor: color }]}>
        <Icon source={mapIcon(kindIcon(item.kind))} size={14} color="#ffffff" />
      </View>
      <View style={styles.rowBody}>
        <Text style={[styles.rowTitle, { color: t.onSurface }]} numberOfLines={2}>
          {item.title}
        </Text>
        <Text style={[styles.rowTime, { color: t.onSurfaceVar }]}>
          {formatDateTime(item.createdAt, locale)}
        </Text>
      </View>
      <Pressable
        onPress={onRemove}
        accessibilityLabel={translate('notifications.removeLabel')}
        hitSlop={8}
        style={styles.removeBtn}
      >
        <Icon source={mapIcon('close')} size={16} color={t.onSurfaceVar} />
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  empty: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    fontSize: 14,
    lineHeight: 20,
  },
  // The `InfoRow` rhythm, so a notification row and a Settings row read as the
  // same kind of thing.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 14,
  },
  kindDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 14,
    lineHeight: 19,
  },
  rowTime: {
    fontSize: 12,
  },
  removeBtn: {
    padding: 4,
  },
});

export default NotificationsScreen;
