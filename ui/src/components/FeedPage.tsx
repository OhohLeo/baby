import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import AppBar from './AppBar';
import M3Card from './M3Card';

type FeedPageProps = {
  /** Page name, rendered in the `AppBar` exactly as Settings and Photos do. */
  title: string;
  /** Optional text action above the card ("Clear all", "Export"). */
  action?: { label: string; onPress: () => void } | null;
  /** Rendered under the card body, outside it: hints and failure notices. */
  footer?: React.ReactNode;
  children: React.ReactNode;
};

/**
 * The shell both feed pages share: device logs and notifications.
 *
 * Replaces the `RailPopover` these two used to open in. A popover anchored to
 * an 84px rail could be 320x360 at most, which is a cramped way to read a
 * 999-line log; as routed pages they get the whole content column, and they
 * reach the Settings layout vocabulary directly (`AppBar` + `M3Card`) instead of
 * imitating it.
 *
 * It is one component for the same reason `RailPopover` was: `yarn dup` (jscpd)
 * is a hard gate, and two hand-copied page shells would both fail the build and
 * drift apart.
 *
 * Deliberately NOT a `ScrollView`, unlike `SettingsScreen`: the log page scrolls
 * a `FlatList`, and a virtualised list nested in a scroll view loses its
 * virtualisation (and warns). Each page brings its own scrolling container as
 * the card body.
 */
const FeedPage: React.FC<FeedPageProps> = ({ title, action, footer, children }) => {
  const t = useThemeTokens();

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      <AppBar title={title} />
      {action ? (
        <View style={styles.actionRow}>
          <Pressable onPress={action.onPress} accessibilityLabel={action.label} hitSlop={8}>
            <Text style={[styles.action, { color: t.primary }]}>{action.label}</Text>
          </Pressable>
        </View>
      ) : null}
      <M3Card style={styles.body} contentStyle={styles.bodyContent}>
        {children}
      </M3Card>
      {footer}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingBottom: 20,
  },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingBottom: 8,
  },
  action: {
    fontSize: 13,
    fontWeight: '600',
  },
  body: {
    // Takes the rest of the column — these pages are the content, not a section
    // of it, so the card grows instead of hugging its rows.
    flex: 1,
    marginBottom: 0,
  },
  bodyContent: {
    flex: 1,
    paddingVertical: 4,
  },
});

export default FeedPage;
