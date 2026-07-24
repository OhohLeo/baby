import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Icon } from 'react-native-paper';
import { ConnectionState } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';

type IconState = ConnectionState;

type ConnectionIconsProps = {
  btState: IconState;
  wifiState: IconState;
  size?: number;
  gap?: number;
};

const ConnectionIcons: React.FC<ConnectionIconsProps> = ({
  btState,
  wifiState,
  size = 20,
  gap = 8,
}) => {
  const t = useThemeTokens();

  const colorFor = (state: IconState) => (state === 'connected' ? t.primary : t.outline);

  return (
    <View style={[styles.row, { gap }]}>
      <View accessibilityLabel={`Bluetooth ${btState}`} style={styles.iconWrap}>
        <Icon source={mapIcon('bluetooth')} size={size} color={colorFor(btState)} />
      </View>
      <View accessibilityLabel={`Wi-Fi ${wifiState}`} style={styles.iconWrap}>
        <Icon source={mapIcon('wifi')} size={size} color={colorFor(wifiState)} />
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
