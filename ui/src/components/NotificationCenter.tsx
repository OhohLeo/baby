import React from 'react';
import { View, StyleSheet, Pressable, ScrollView } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useNotificationsStore } from '@/stores/notifications-store';
import type { AppNotification, NotificationKind } from '@/types/notification';
import RailPopover from './RailPopover';

type NotificationCenterProps = {
  visible: boolean;
  onClose: () => void;
};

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
      // as 'disconnected' keeps the panel visually calm.
      return t.onSurfaceVar;
    case 'photo':
      return t.primary;
  }
}

function formatTime(createdAt: number): string {
  return new Date(createdAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Connection-event feed, anchored off the notification bell in the nav rail.
 *
 * A flat, newest-first list: the store already caps and orders it, and grouping
 * by kind would bury the thing the user opened it for (what just happened).
 * All the panel chrome — position, header, card — belongs to `RailPopover`,
 * which the log feed shares.
 */
const NotificationCenter: React.FC<NotificationCenterProps> = ({ visible, onClose }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const items = useNotificationsStore((state) => state.items);
  const clear = useNotificationsStore((state) => state.clear);
  const remove = useNotificationsStore((state) => state.remove);

  return (
    <RailPopover
      visible={visible}
      title={translate('notifications.title')}
      onClose={onClose}
      closeLabel={translate('notifications.closeLabel')}
      action={
        items.length > 0 ? { label: translate('notifications.clearAll'), onPress: clear } : null
      }
    >
      {items.length === 0 ? (
        <Text style={[styles.empty, { color: t.onSurfaceVar }]}>
          {translate('notifications.empty')}
        </Text>
      ) : (
        <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
          {items.map((item) => (
            <NotificationRow key={item.id} item={item} onRemove={() => remove(item.id)} />
          ))}
        </ScrollView>
      )}
    </RailPopover>
  );
};

type RowProps = {
  item: AppNotification;
  onRemove: () => void;
};

const NotificationRow: React.FC<RowProps> = ({ item, onRemove }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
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
          {formatTime(item.createdAt)}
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
  list: {
    maxHeight: 260,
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

export default NotificationCenter;
