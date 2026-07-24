import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';

type ConnectionIconsProps = {
  paired: boolean;
  size?: number;
  gap?: number;
};

const ConnectionIcons: React.FC<ConnectionIconsProps> = ({ paired, size = 20, gap = 8 }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();

  if (!paired) {
    // Keep a placeholder so the row's vertical rhythm is stable when toggling;
    // no icons and no a11y labels are exposed for an unpaired device.
    return <View style={[styles.row, { gap }]} />;
  }

  return (
    <View style={[styles.row, { gap }]}>
      <View
        accessibilityLabel={`${translate('common.bluetooth')} ${translate('common.paired')}`}
        style={styles.iconWrap}
      >
        <Icon source={mapIcon('bluetooth')} size={size} color={t.primary} />
      </View>
      <View
        accessibilityLabel={`${translate('common.wifi')} ${translate('common.present')}`}
        style={styles.iconWrap}
      >
        <Icon source={mapIcon('wifi')} size={size} color={t.primary} />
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
