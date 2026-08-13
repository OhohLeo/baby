import React from 'react';
import { View, StyleSheet, Pressable, useWindowDimensions } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';
import { createShadow } from '@/utils/shadow';
import SectionLabel from './SectionLabel';
import M3Card from './M3Card';

/** Widest the panel gets on a roomy window. */
const PANEL_WIDTH = 320;
/** Breathing room between the panel and the right edge of the window. */
const PANEL_MARGIN = 12;
/** `NavRail`'s fixed width — the panel opens flush against it. */
const RAIL_WIDTH = 84;
/** Bell/log button left inset inside the rail, so `left` is measured from it. */
const BUTTON_INSET = (RAIL_WIDTH - 44) / 2;

type RailPopoverProps = {
  visible: boolean;
  /** Rendered as a `SectionLabel`, matching the Settings screen's section headers. */
  title: string;
  onClose: () => void;
  /** Accessibility label for the close button — each panel names its own. */
  closeLabel: string;
  /** Optional text action in the header row ("Clear all", "Export"). */
  action?: { label: string; onPress: () => void } | null;
  children: React.ReactNode;
};

/**
 * The shell both rail panels share: the notification center and the log feed.
 *
 * ANCHORING. Its owner is a `position: 'relative'` wrapper around a rail button,
 * so the panel opens to the RIGHT of the rail rather than below the button —
 * there is no room below, the buttons sit at the bottom of an 84px column. It
 * grows upward from the button (`bottom: 0`) for the same reason. `NavRail`
 * carries the `zIndex` that lets it paint over the main content column.
 *
 * WIDTH. Clamped against the window, and the clamp must subtract the rail width
 * as well as the margins — the panel starts at the rail's right edge, so the
 * space available to it is the window minus that column. (The older top-right
 * anchor only had to subtract its margins, which is why this looks like more
 * arithmetic than it used to be.)
 *
 * STYLING. Deliberately the Settings screen's vocabulary rather than a menu's:
 * a `SectionLabel` heading and an `M3Card` body on the `InfoRow` rhythm, with
 * rows stacked and no dividers — see `SettingsScreen`'s About section, which is
 * the same shape. It exists as one component because `yarn dup` (jscpd) is a
 * hard gate and two hand-copied popovers would fail the build, but the real
 * reason is that the two panels should not be allowed to drift apart.
 */
const RailPopover: React.FC<RailPopoverProps> = ({
  visible,
  title,
  onClose,
  closeLabel,
  action,
  children,
}) => {
  const t = useThemeTokens();
  const { width: windowWidth } = useWindowDimensions();
  const panelWidth = Math.min(
    PANEL_WIDTH,
    Math.max(200, windowWidth - RAIL_WIDTH - PANEL_MARGIN * 2),
  );

  if (!visible) {
    return null;
  }

  return (
    <View
      style={[
        styles.panel,
        { width: panelWidth, backgroundColor: t.surface, borderColor: t.outlineVar },
        createShadow('0px 8px 24px rgba(0, 0, 0, 0.18)'),
      ]}
      accessibilityLabel={title}
    >
      <View style={styles.header}>
        <View style={styles.headerTitle}>
          <SectionLabel>{title}</SectionLabel>
        </View>
        {action ? (
          <Pressable onPress={action.onPress} accessibilityLabel={action.label} hitSlop={8}>
            <Text style={[styles.action, { color: t.primary }]}>{action.label}</Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={onClose}
          accessibilityLabel={closeLabel}
          style={[styles.closeBtn, { backgroundColor: t.surface2 }]}
        >
          <Icon source={mapIcon('close')} size={16} color={t.onSurfaceVar} />
        </Pressable>
      </View>
      <M3Card style={styles.body}>{children}</M3Card>
    </View>
  );
};

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    // Flush against the rail's right edge, growing upward from the button:
    // there is no room below it at the bottom of the rail.
    bottom: 0,
    left: RAIL_WIDTH - BUTTON_INSET,
    maxHeight: 360,
    borderRadius: 20,
    borderWidth: 1,
    zIndex: 20,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: 12,
    gap: 8,
  },
  headerTitle: {
    flex: 1,
  },
  action: {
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
  body: {
    marginHorizontal: 12,
    marginBottom: 12,
  },
});

export default RailPopover;
