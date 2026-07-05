import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Device } from '@/types/device';
import DetailHead from './DetailHead';
import InfoRow from './InfoRow';
import M3Card from './M3Card';
import M3Divider from './M3Divider';
import { useLocale } from '@/contexts/LocaleContext';

type WifiSectionProps = {
  device: Device;
};

const WifiSection: React.FC<WifiSectionProps> = ({ device }) => {
  const { t } = useLocale();

  return (
    <M3Card style={styles.card}>
      <DetailHead icon="wifi" title={t('common.wifi')} on statusText={t('wifi.connected')} />
      <View>
        <M3Divider inset={18} />
        <InfoRow label={t('wifi.ipAddress')} value={device.ip ?? '—'} mono />
      </View>
    </M3Card>
  );
};

const styles = StyleSheet.create({
  card: {
    marginBottom: 16,
  },
});

export default WifiSection;
