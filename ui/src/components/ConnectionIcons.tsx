import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { ConnectionState } from '@/types/device';

type ConnectionIconsProps = {
  paired: boolean;
  btState: ConnectionState;
  wifiState: ConnectionState;
  size?: number;
  gap?: number;
};

/**
 * Connection iconography, in three states:
 *  - BLE-paired (ui_spec decision #7): both icons in the theme primary, labelled
 *    with the paired/present vocabulary;
 *  - not paired but linked over Wi-Fi (manual/mDNS add): per-transport state
 *    icons with the `Bluetooth <state>` / `Wi-Fi <state>` labels, so a reachable
 *    Wi-Fi device is still distinguishable from an unreachable one;
 *  - neither (a discovered, never-connected device): an empty row of the same
 *    height, so the layout does not shift when the device is connected.
 */
const ConnectionIcons: React.FC<ConnectionIconsProps> = ({
  paired,
  btState,
  wifiState,
  size = 20,
  gap = 8,
}) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();

  const linked = btState === 'connected' || wifiState === 'connected';

  if (!paired && !linked) {
    return <View style={[styles.row, { gap }]} />;
  }

  // The unpaired labels keep the raw `<transport> <state>` wording the Wi-Fi
  // flows have always exposed (asserted by the web E2E suite); the paired
  // labels use the translated paired/present vocabulary from ui_spec #9.
  const btLabel = paired
    ? `${translate('common.bluetooth')} ${translate('common.paired')}`
    : `${translate('common.bluetooth')} ${btState}`;
  const wifiLabel = paired
    ? `${translate('common.wifi')} ${translate('common.present')}`
    : `${translate('common.wifi')} ${wifiState}`;

  return (
    <View style={[styles.row, { gap }]}>
      <View accessibilityLabel={btLabel} style={styles.iconWrap}>
        <Icon
          source={mapIcon('bluetooth')}
          size={size}
          color={paired || btState === 'connected' ? t.primary : t.outline}
        />
      </View>
      <View accessibilityLabel={wifiLabel} style={styles.iconWrap}>
        <Icon
          source={mapIcon('wifi')}
          size={size}
          color={paired || wifiState === 'connected' ? t.primary : t.outline}
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconWrap: {
    // No layout changes; only used to expose an accessibility label per icon so
    // tests (and screen readers) can target individual connection-state icons.
  },
});

export default ConnectionIcons;
