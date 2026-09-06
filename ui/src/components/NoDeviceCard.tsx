import React from 'react';
import { StyleSheet } from 'react-native';
import { Button, Text } from 'react-native-paper';
import M3Card from '@/components/M3Card';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

/**
 * What a device-shaped screen shows when there is no device.
 *
 * Every such screen says the same thing and offers the same way out, so it says
 * it in the same words and the same shape: two lines and a button to the
 * devices sheet. `SettingsScreen` keeps its own empty state — that one lives
 * INSIDE the device card and reads as a slot waiting to be filled, which is a
 * different message from "this screen has nothing to show you".
 */
const NoDeviceCard = () => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { openDevices } = useDevicesPanel();

  return (
    <M3Card elevated style={styles.card} contentStyle={styles.content}>
      <Text style={[styles.body, { color: t.onSurface }]}>
        {translate('settings.noDeviceSelected')}
      </Text>
      <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
        {translate('settings.openDevicesHint')}
      </Text>
      <Button
        mode="outlined"
        onPress={openDevices}
        accessibilityLabel={translate('nav.openDevices')}
      >
        {translate('common.devices')}
      </Button>
    </M3Card>
  );
};

const styles = StyleSheet.create({
  card: { marginBottom: 4 },
  content: { gap: 8 },
  body: { fontSize: 15, textAlign: 'center' },
  hint: { fontSize: 13, textAlign: 'center' },
});

export default NoDeviceCard;
