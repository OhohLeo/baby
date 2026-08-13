import React, { useState } from 'react';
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
import RailPopover from './RailPopover';

const ROW_HEIGHT = 44;

type LogCenterProps = {
  visible: boolean;
  onClose: () => void;
};

/**
 * The device log feed, anchored off the log button in the nav rail.
 *
 * A `FlatList` rather than a `ScrollView` because the window holds up to 999
 * rows — the notification panel's handful can afford to all exist at once, this
 * cannot. `getItemLayout` is supplied for the same reason, so scrolling does not
 * have to measure.
 *
 * Export sits in the header where notifications keep "Clear all". It writes
 * NDJSON of exactly what came off the wire, so an exported file is comparable
 * with the device's own serial output rather than a re-rendering of it.
 */
const LogCenter: React.FC<LogCenterProps> = ({ visible, onClose }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const lines = useLogsStore((state) => state.lines);
  const capped = useLogsStore((state) => state.capped);
  const [exportError, setExportError] = useState(false);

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
    <RailPopover
      visible={visible}
      title={translate('logs.sectionTitle')}
      onClose={onClose}
      closeLabel={translate('logs.closeLabel')}
      action={
        lines.length > 0
          ? { label: translate('logs.export'), onPress: () => void handleExport() }
          : null
      }
    >
      {lines.length === 0 ? (
        <Text style={[styles.empty, { color: t.onSurfaceVar }]}>{translate('logs.empty')}</Text>
      ) : (
        <FlatList
          style={styles.list}
          data={lines}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <LogRow line={item} />}
          getItemLayout={(_, index) => ({
            length: ROW_HEIGHT,
            offset: ROW_HEIGHT * index,
            index,
          })}
          initialNumToRender={20}
        />
      )}
      {capped ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('logs.bufferTruncated')}
        </Text>
      ) : null}
      {exportError ? (
        <Text style={[styles.hint, { color: t.error }]}>{translate('logs.exportFailed')}</Text>
      ) : null}
    </RailPopover>
  );
};

const LogRow: React.FC<{ line: ParsedLogLine }> = ({ line }) => {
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
          // Device UPTIME, not a wall clock — see `log-parse`. Rendering it as a
          // date would put every line in January 1970.
          <Text style={[styles.uptime, { color: t.onSurfaceVar }]}>
            {formatUptime(line.uptimeMs)}
          </Text>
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
  list: {
    maxHeight: 260,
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
  msg: {
    fontSize: 12,
    fontFamily: 'monospace',
  },
  hint: {
    paddingHorizontal: 18,
    paddingBottom: 12,
    fontSize: 12,
  },
});

export default LogCenter;
