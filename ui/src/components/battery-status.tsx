import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import { refreshBattery } from '@/services/battery-session';
import { useBatteryReading } from '@/hooks/use-battery-reading';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import type { Device } from '@/types/device';

/** The latest estimate, explicitly old whenever its session or publication expires. */
export default function BatteryStatusRow({ device }: { device: Device }): React.ReactElement {
  const { t, locale } = useLocale();
  const theme = useThemeTokens();
  const { reading, usable, old } = useBatteryReading(device);
  const snapshot = reading?.snapshot;
  let text = t('battery.title');
  if (
    snapshot?.level_pct !== null &&
    snapshot?.level_pct !== undefined &&
    snapshot.voltage_mv !== null
  ) {
    const voltage = (snapshot.voltage_mv / 1000).toFixed(2);
    const formattedVoltage = locale === 'fr' ? voltage.replace('.', ',') : voltage;
    text += ` ≈ ${snapshot.level_pct}${locale === 'fr' ? ' ' : ''}% · ${formattedVoltage} V`;
  }
  const chargeLabel =
    snapshot === undefined || (snapshot.charge_state === 'unknown' && snapshot.voltage_mv === null)
      ? t('battery.unavailable')
      : t(`battery.${snapshot.charge_state}`);
  text += ` · ${chargeLabel}`;
  if (old) text = `${t('battery.lastReading')} · ${text}`;

  return (
    <View style={styles.container}>
      <Text accessibilityLabel={text} style={{ color: theme.onSurfaceVar }}>
        {text}
      </Text>
      <Button
        mode="text"
        compact
        accessibilityLabel={t('battery.refresh')}
        loading={reading?.refreshing ?? false}
        disabled={!usable || reading?.refreshing === true}
        onPress={() => {
          void refreshBattery(device.id);
        }}
        style={styles.refresh}
      >
        {t('battery.refresh')}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 16, gap: 4 },
  refresh: { alignSelf: 'flex-start' },
});
