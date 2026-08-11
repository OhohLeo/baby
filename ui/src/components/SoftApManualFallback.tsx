import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import { SOFTAP_PASSWORD, SOFTAP_SSID } from '@/constants/ble';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

type SoftApManualFallbackProps = {
  /** Hands the retry back to `requestSoftApRejoin` — the caller owns the device id. */
  onRetry: () => void;
};

/**
 * Manual SoftAP join fallback: instructions + literal credentials + a retry
 * button. Shown whenever `useSoftApJoin` has given up on the automatic join
 * (`apJoinState` is `'manual'` or `'unsupported'`).
 *
 * Shared by two mount points on purpose, rather than duplicated:
 * - `WifiSetup` (Settings), while the SoftAP hand-off (`phase === 'softap'`)
 *   is on screen.
 * - `PhotosScreen`, which — unlike `WifiSetup` — stays mounted after
 *   `TRANSPORT:wifi_ap` lands, so it is where the fallback actually needs to
 *   stay reachable from once the user has navigated to Photos.
 */
const SoftApManualFallback: React.FC<SoftApManualFallbackProps> = ({ onRetry }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();

  return (
    <View style={styles.column}>
      <Text style={[styles.instructionText, { color: t.onSurfaceVar }]}>
        {translate('wifi.joinDeclinedHint')}
      </Text>
      <Text style={[styles.instructionText, { color: t.onSurfaceVar }]}>
        {translate('wifi.hotspotInstructions')}
      </Text>
      <Text style={[styles.instructionText, { color: t.onSurfaceVar }]}>
        {translate('wifi.hotspotReachabilityHint')}
      </Text>
      <View style={[styles.credentialsCard, { borderColor: t.outline }]}>
        <Text style={[styles.credLabel, { color: t.onSurfaceVar }]}>
          {translate('wifi.network')}
        </Text>
        <Text style={[styles.credValue, { color: t.onSurface }]}>{SOFTAP_SSID}</Text>
        <Text style={[styles.credLabel, { color: t.onSurfaceVar }]}>
          {translate('wifi.password')}
        </Text>
        <Text style={[styles.credValue, { color: t.onSurface }]}>{SOFTAP_PASSWORD}</Text>
      </View>
      <Button
        mode="text"
        onPress={onRetry}
        accessibilityLabel={translate('wifi.joinAutomatically')}
      >
        {translate('wifi.joinAutomatically')}
      </Button>
    </View>
  );
};

const styles = StyleSheet.create({
  column: {
    gap: 12,
  },
  instructionText: {
    fontSize: 13,
    lineHeight: 18,
  },
  credentialsCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    gap: 4,
  },
  credLabel: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  credValue: {
    fontSize: 14,
    fontFamily: 'monospace',
  },
});

export default SoftApManualFallback;
