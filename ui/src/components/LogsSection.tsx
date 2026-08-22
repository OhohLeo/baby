import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, Switch } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useLogStreamingControls } from '@/contexts/LogStreamingContext';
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
 * It renders NOTHING about the lines themselves — not the text, not a count,
 * not the eviction notice. They live in `logs-store` and are read on the Logs
 * page, which owns every readout about them. This section is the switch and
 * the one thing the switch itself can fail at: a refused start. A line counter
 * here was a second, always-stale place to learn the same fact.
 */
const LogsSection: React.FC<LogsSectionProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  // The session itself lives in `AppShell` (see `LogStreamingContext`): it has
  // to outlive this screen, which unmounts the moment the user navigates to the
  // Logs page to read what the switch collected.
  const { streaming, error, start, stop } = useLogStreamingControls();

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
