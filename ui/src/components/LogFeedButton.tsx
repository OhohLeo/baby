import React from 'react';
import { View, StyleSheet, Pressable, StyleProp, ViewStyle } from 'react-native';
import { Badge, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { iconButtonStyles } from '@/constants/icon-button';
import { useLogsStore } from '@/stores/logs-store';

/** Above this the badge stops counting and just says "a lot". */
const BADGE_CAP = 999;

type LogFeedButtonProps = {
  /** True while `/logs` is the current route — the filled glyph, like a nav item. */
  active: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
};

/**
 * Nav-rail entry for the device log feed, directly below the notification bell
 * and sharing its shape (`iconButtonStyles.button`, Paper `Badge`).
 *
 * It navigates to the `/logs` page rather than opening a panel, so `active`
 * means "that page is showing" and is reported as `selected` — the state a
 * destination has, where a popover had `expanded`.
 *
 * The badge counts lines received SINCE THE PAGE WAS LAST OPENED and clears on
 * open — the same semantics as the bell above it, so two adjacent counters do
 * not mean two different things. Past the cap it reads `+999`; the retention
 * window is the same size, so a badge at the cap also means the window has
 * turned over at least once.
 */
const LogFeedButton: React.FC<LogFeedButtonProps> = ({ active, onPress, style }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const unread = useLogsStore((state) => state.unread);

  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={translate('nav.openLogs')}
      accessibilityState={{ selected: active }}
      style={[iconButtonStyles.button, style]}
    >
      <Icon
        source={mapIcon(active ? 'logs' : 'logs_none')}
        size={22}
        color={active ? t.primary : t.onSurfaceVar}
      />
      {unread > 0 && (
        <View style={styles.badgeWrap} pointerEvents="none">
          <Badge size={16} style={[styles.badge, { backgroundColor: t.primary }]}>
            {unread > BADGE_CAP ? `+${BADGE_CAP}` : unread}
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

export default LogFeedButton;
