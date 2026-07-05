import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { Transport } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';

type TransportTagProps = {
  transport: Transport;
};

const TransportTag: React.FC<TransportTagProps> = ({ transport }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const isBluetooth = transport === 'bluetooth';

  return (
    <View style={[styles.tag, { backgroundColor: t.surface2 }]}>
      <Icon source={mapIcon(isBluetooth ? 'bluetooth' : 'wifi')} size={13} color={t.onSurfaceVar} />
      <Text style={[styles.label, { color: t.onSurfaceVar }]}>
        {isBluetooth ? translate('common.bluetooth') : translate('common.wifi')}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 22,
    paddingHorizontal: 9,
    borderRadius: 7,
  },
  label: {
    fontSize: 11,
    fontWeight: '500',
  },
});

export default TransportTag;
