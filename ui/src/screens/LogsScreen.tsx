import React, { useEffect, useMemo, useState } from 'react';
import { View, StyleSheet, FlatList } from 'react-native';
import { Text } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useLogsStore } from '@/stores/logs-store';
import {
  LOG_LEVEL,
  formatUptime,
  levelName,
  toNdjson,
  type ParsedLogLine,
} from '@/utils/log-parse';
import { exportLogs } from '@/utils/export-logs';
import { groupByMinute } from '@/utils/log-grouping';
import FeedPage from '@/components/FeedPage';

const ROW_HEIGHT = 44;

/**
 * The device log feed, as a routed page (`/logs`).
 *
 * A `FlatList` rather than a `ScrollView` because the window holds up to 999
 * rows — the notification page's handful can afford to all exist at once, this
 * cannot. `getItemLayout` is supplied for the same reason, so scrolling does not
 * have to measure. Now that this is a full page rather than a 260px popover
 * body, the list is worth virtualising for real.
 *
 * Export writes NDJSON of exactly what came off the wire, so an exported file is
 * comparable with the device's own serial output rather than a re-rendering of
 * it.
 *
 * Streaming is NOT controlled here — it is enabled from Settings alone. This
 * page reads.
 */
const LogsScreen = () => {
  const t = useThemeTokens();
  const { t: translate, locale } = useLocale();
  const lines = useLogsStore((state) => state.lines);
  const capped = useLogsStore((state) => state.capped);
  const markRead = useLogsStore((state) => state.markRead);
  const [exportError, setExportError] = useState(false);

  const rows = useMemo(() => groupByMinute(lines, locale), [lines, locale]);

  // The badge counts lines that arrived WHILE THE USER WAS NOT LOOKING, so it
  // has to stay clear for as long as this page is on screen — not just at the
  // moment it opened. Re-running on every batch is what keeps it at zero while
  // a live stream is being read; marking read only on mount left the rail
  // counting up the very lines visible on the page.
  useEffect(() => {
    markRead();
  }, [markRead, lines.length]);

  const handleExport = async () => {
    setExportError(false);
    try {
      await exportLogs(toNdjson(lines));
    } catch {
      // Never silent: the user asked for a file and there is none.
      setExportError(true);
    }
  };

  return (
    <FeedPage
      title={translate('logs.sectionTitle')}
      action={
        lines.length > 0
          ? { label: translate('logs.export'), onPress: () => void handleExport() }
          : null
      }
      footer={
        <>
          {capped ? (
            <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
              {translate('logs.bufferTruncated')}
            </Text>
          ) : null}
          {exportError ? (
            <Text style={[styles.hint, { color: t.error }]}>{translate('logs.exportFailed')}</Text>
          ) : null}
        </>
      }
    >
      {lines.length === 0 ? (
        <Text style={[styles.empty, { color: t.onSurfaceVar }]}>{translate('logs.empty')}</Text>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(item) => item.line.id}
          renderItem={({ item }) => <LogRow line={item.line} minute={item.minute} />}
          getItemLayout={(_, index) => ({
            length: ROW_HEIGHT,
            offset: ROW_HEIGHT * index,
            index,
          })}
          initialNumToRender={20}
        />
      )}
    </FeedPage>
  );
};

const LogRow: React.FC<{ line: ParsedLogLine; minute: string | null }> = ({ line, minute }) => {
  const t = useThemeTokens();
  // Only the levels that mean something went wrong get the error colour; the
  // rest stay muted so a busy stream does not read as a wall of alarm.
  const levelColor = (line.level ?? LOG_LEVEL.INFO) >= LOG_LEVEL.ERROR ? t.error : t.onSurfaceVar;

  return (
    <View style={styles.row}>
      <View style={styles.rowMeta}>
        <Text style={[styles.level, { color: levelColor }]}>{levelName(line.level)}</Text>
        {line.tag ? <Text style={[styles.tag, { color: t.onSurfaceVar }]}>{line.tag}</Text> : null}
        {line.uptimeMs !== undefined ? (
          // Device UPTIME, not a wall clock — see `log-parse`. Kept beside the
          // date because it is the device's own clock, and the only thing that
          // survives an export.
          <Text style={[styles.uptime, { color: t.onSurfaceVar }]}>
            {formatUptime(line.uptimeMs)}
          </Text>
        ) : null}
        {/* Pushed right, and present only on the first line of each minute. */}
        {minute !== null ? (
          <Text style={[styles.minute, { color: t.onSurfaceVar }]}>{minute}</Text>
        ) : null}
      </View>
      <Text
        style={[styles.msg, { color: line.parsed ? t.onSurface : t.onSurfaceVar }]}
        numberOfLines={1}
      >
        {line.msg}
      </Text>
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
  row: {
    height: ROW_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 4,
    gap: 2,
  },
  rowMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  level: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  tag: {
    fontSize: 10,
    letterSpacing: 0.3,
  },
  uptime: {
    fontSize: 10,
  },
  minute: {
    // `marginLeft: auto` rather than a spacer view: the row is a flex row, so
    // this pins the stamp to the right edge whatever precedes it.
    marginLeft: 'auto',
    fontSize: 10,
    fontWeight: '600',
  },
  msg: {
    fontSize: 12,
    fontFamily: 'monospace',
  },
  hint: {
    paddingTop: 10,
    paddingHorizontal: 4,
    fontSize: 12,
  },
});

export default LogsScreen;
