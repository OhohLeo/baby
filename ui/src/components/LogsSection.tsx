import React from 'react';
import { View, StyleSheet, FlatList } from 'react-native';
import { Text, Switch } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useLogStreaming } from '@/hooks/use-log-streaming';
import M3Card from './M3Card';

const LOG_LINE_HEIGHT = 18;
const LIST_MAX_HEIGHT = 220;

type LogsSectionProps = {
  device: Device;
};

/**
 * Settings "Logs" section: a Start/Stop switch over the BLE Log Control
 * characteristic and a capped, virtualized view of the streamed lines.
 * Rendered only for a paired device (see SettingsScreen).
 */
const LogsSection: React.FC<LogsSectionProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { streaming, lines, capped, error, start, stop } = useLogStreaming(device);

  return (
    <M3Card style={styles.sectionCard} contentStyle={styles.content}>
      <View style={styles.headerRow}>
        <Text style={[styles.status, { color: t.onSurfaceVar }]}>
          {streaming ? translate('logs.streaming') : translate('logs.idle')}
        </Text>
        <Switch
          value={streaming}
          onValueChange={streaming ? stop : start}
          accessibilityRole="switch"
          accessibilityLabel={translate('nav.toggleLogStreaming', { name: device.short })}
        />
      </View>

      <FlatList
        style={styles.list}
        data={lines}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item }) => (
          <Text style={[styles.logLine, { color: t.onSurface }]} numberOfLines={1}>
            {item}
          </Text>
        )}
        getItemLayout={(_, index) => ({
          length: LOG_LINE_HEIGHT,
          offset: LOG_LINE_HEIGHT * index,
          index,
        })}
        initialNumToRender={20}
        accessibilityLabel={translate('logs.viewLabel', { name: device.short })}
        ListEmptyComponent={
          <Text style={[styles.hint, { color: t.onSurfaceVar }]}>{translate('logs.empty')}</Text>
        }
      />

      {capped ? (
        <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
          {translate('logs.bufferTruncated')}
        </Text>
      ) : null}
      {error !== null ? (
        <Text style={[styles.hint, { color: t.error }]}>
          {`${translate('logs.stopped')} — ${error}`}
        </Text>
      ) : null}
    </M3Card>
  );
};

const styles = StyleSheet.create({
  sectionCard: {
    marginBottom: 16,
  },
  content: {
    padding: 16,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  status: {
    fontSize: 14,
  },
  list: {
    marginTop: 12,
    maxHeight: LIST_MAX_HEIGHT,
  },
  logLine: {
    height: LOG_LINE_HEIGHT,
    fontSize: 11,
    fontFamily: 'monospace',
  },
  hint: {
    marginTop: 8,
    fontSize: 12,
  },
});

export default LogsSection;
