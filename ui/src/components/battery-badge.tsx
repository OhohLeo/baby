import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Icon, Text } from 'react-native-paper';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useBatteryReading } from '@/hooks/use-battery-reading';
import type { Device } from '@/types/device';

const ICON_SIZE = 18;

/** MaterialCommunityIcons ships the battery outline in tenths: `battery-10` … `battery-90`. */
function batteryGlyph(levelPct: number): string {
  const tenth = Math.round(levelPct / 10) * 10;
  if (tenth >= 100) return 'battery';
  if (tenth <= 0) return 'battery-outline';
  return `battery-${tenth}`;
}

/**
 * Compact level for the device-name row: an estimated direction arrow (green up
 * while likely charging, red down while likely discharging), the glyph and the
 * percent. Nothing renders without a numeric level; an old reading stays visible
 * but dimmed, matching the detailed row's "Last reading" treatment.
 */
export default function BatteryBadge({ device }: { device: Device }): React.ReactElement | null {
  const { t, locale } = useLocale();
  const theme = useThemeTokens();
  const { reading, old } = useBatteryReading(device);
  const snapshot = reading?.snapshot;
  if (
    snapshot?.level_pct === null ||
    snapshot?.level_pct === undefined ||
    snapshot.charge_state === 'unsupported'
  )
    return null;

  const percent = `${snapshot.level_pct}${locale === 'fr' ? ' ' : ''}%`;
  let label = `${t('battery.title')} ${percent}, ${t(`battery.badge.${snapshot.charge_state}`)}`;
  if (old) label = `${t('battery.lastReading')} · ${label}`;
  const arrow =
    snapshot.charge_state === 'charging'
      ? { glyph: 'arrow-up', color: theme.success }
      : snapshot.charge_state === 'not_charging'
        ? { glyph: 'arrow-down', color: theme.error }
        : null;

  return (
    <View
      accessible
      accessibilityLabel={label}
      style={old ? [styles.badge, styles.old] : styles.badge}
    >
      {arrow ? <Icon source={arrow.glyph} size={ICON_SIZE} color={arrow.color} /> : null}
      <Icon source={batteryGlyph(snapshot.level_pct)} size={ICON_SIZE} color={theme.onSurfaceVar} />
      <Text style={[styles.percent, { color: theme.onSurfaceVar }]}>{percent}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  old: { opacity: 0.5 },
  percent: { fontSize: 14, fontVariant: ['tabular-nums'] },
});
