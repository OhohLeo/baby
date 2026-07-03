import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import DetailHead from './DetailHead';
import InfoRow from './InfoRow';
import M3Card from './M3Card';
import M3Divider from './M3Divider';

type BleSectionProps = {
  device: Device;
};

const BleSection: React.FC<BleSectionProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const btOn = device.transport === 'bluetooth' && device.connected;
  const btStatus = device.connected ? translate('common.paired') : translate('common.off');

  return (
    <M3Card style={styles.card}>
      <DetailHead
        icon="bluetooth"
        title={translate('common.bluetooth')}
        on={btOn}
        statusText={btStatus}
      />
      {btOn ? (
        <View>
          <M3Divider inset={18} />
          <InfoRow label={translate('ble.deviceName')} value={device.name} mono />
          <M3Divider inset={18} />
          <InfoRow label={translate('ble.address')} value={device.mac ?? '—'} mono />
          <M3Divider inset={18} />
          <InfoRow label={translate('ble.signal')} value={device.btRssi ?? '—'} mono />
          <M3Divider inset={18} />
          <InfoRow label={translate('ble.role')} value={translate('ble.roleValue')} muted />
        </View>
      ) : (
        <Text style={[styles.offNote, { color: t.onSurfaceVar }]}>
          {translate('ble.notPaired')}
        </Text>
      )}
    </M3Card>
  );
};

const styles = StyleSheet.create({
  card: {
    marginBottom: 16,
  },
  offNote: {
    paddingHorizontal: 18,
    paddingBottom: 16,
    fontSize: 13,
    lineHeight: 18,
  },
});

export default BleSection;
