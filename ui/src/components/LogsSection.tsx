import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, Switch } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useLogStreaming } from '@/hooks/use-log-streaming';
import { useLogsStore } from '@/stores/logs-store';
import M3Card from './M3Card';

type LogsSectionProps = {
  device: Device;
};

/**
 * Settings "Logs" section: the Start/Stop switch over the BLE Log Control
 * characteristic. Rendered only for a paired device (see SettingsScreen), and
 * this is the ONLY place streaming can be turned on or off — the rail feed is a
 * reader, never a toggle.
 *
 * It no longer renders the lines themselves. They used to live in this
 * component's hook state, which meant navigating away from Settings destroyed
 * the buffer; they now go to `logs-store` and are read in the nav rail's log
 * panel, which outlives this screen. What stays here is the control, the
 * streaming state, and the two things that need explaining when they happen:
 * eviction and a refused start.
 */
const LogsSection: React.FC<LogsSectionProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { streaming, error, start, stop } = useLogStreaming(device);
  const lineCount = useLogsStore((state) => state.lines.length);
  const capped = useLogsStore((state) => state.capped);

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

      {/* Where the lines went, said once — otherwise turning the switch on
          appears to do nothing at all from this screen. */}
      <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
        {translate('logs.collected', { count: lineCount })}
      </Text>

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
  hint: {
    marginTop: 8,
    fontSize: 12,
  },
});

export default LogsSection;
