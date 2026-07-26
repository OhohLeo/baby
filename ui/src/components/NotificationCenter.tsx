import React from 'react';
import { View, StyleSheet, Pressable, ScrollView, useWindowDimensions } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { createShadow } from '@/utils/shadow';
import { useNotificationsStore } from '@/stores/notifications-store';
import type { AppNotification, NotificationKind } from '@/types/notification';

type NotificationCenterProps = {
  visible: boolean;
  onClose: () => void;
};

const PANEL_WIDTH = 320;
const PANEL_MARGIN = 12;

function kindIcon(kind: NotificationKind): string {
  switch (kind) {
    case 'connected':
      return 'bluetooth';
    case 'disconnected':
      return 'link_off';
    case 'connection_failed':
      return 'error';
    case 'sleeping':
      // §4: 'sleep' (moon) glyph; the ICON_MAP entry lands in commit 5. Until
      // then `mapIcon('sleep')` falls back to the literal name, so the icon still
      // renders and the switch stays exhaustive.
      return 'sleep';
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

const NotificationCenter: React.FC<NotificationCenterProps> = ({ visible, onClose }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { width: windowWidth } = useWindowDimensions();
  const items = useNotificationsStore((state) => state.items);
  const clear = useNotificationsStore((state) => state.clear);
  const remove = useNotificationsStore((state) => state.remove);
  // Cap to viewport — do not use maxWidth: '100%' (parent is only as wide as the bell).
  const panelWidth = Math.min(PANEL_WIDTH, Math.max(200, windowWidth - PANEL_MARGIN * 2));

  if (!visible) {
    return null;
  }

  return (
    <View
      style={[
        styles.panel,
        {
          width: panelWidth,
          backgroundColor: t.surface,
          borderColor: t.outlineVar,
        },
        createShadow('0px 8px 24px rgba(0, 0, 0, 0.18)'),
      ]}
      accessibilityLabel={translate('notifications.title')}
    >
      <View style={styles.header}>
        <Text style={[styles.title, { color: t.onSurface }]}>
          {translate('notifications.title')}
        </Text>
        {items.length > 0 && (
          <Pressable
            onPress={clear}
            accessibilityLabel={translate('notifications.clearAll')}
            hitSlop={8}
          >
            <Text style={[styles.clear, { color: t.primary }]}>
              {translate('notifications.clearAll')}
            </Text>
          </Pressable>
        )}
        <Pressable
          onPress={onClose}
          accessibilityLabel={translate('notifications.closeLabel')}
          style={[styles.closeBtn, { backgroundColor: t.surface2 }]}
        >
          <Icon source={mapIcon('close')} size={16} color={t.onSurfaceVar} />
        </Pressable>
      </View>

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
    </View>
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
    <View
      style={[
        styles.row,
        {
          backgroundColor: item.read ? 'transparent' : t.surface1,
          borderBottomColor: t.outlineVar,
        },
      ]}
    >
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
  panel: {
    position: 'absolute',
    top: 44,
    right: 0,
    maxHeight: 320,
    borderRadius: 16,
    borderWidth: 1,
    zIndex: 20,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
  },
  clear: {
    fontSize: 13,
    fontWeight: '600',
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: {
    paddingHorizontal: 14,
    paddingBottom: 16,
    fontSize: 13,
  },
  list: {
    maxHeight: 260,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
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
    fontSize: 13,
    lineHeight: 18,
  },
  rowTime: {
    fontSize: 11,
  },
  removeBtn: {
    padding: 4,
  },
});

export default NotificationCenter;
