import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Device } from '@/types/device';
import DetailHead from './DetailHead';
import InfoRow from './InfoRow';
import M3Card from './M3Card';
import M3Divider from './M3Divider';

type WifiSectionProps = {
  device: Device;
};

const WifiSection: React.FC<WifiSectionProps> = ({ device }) => {
  return (
    <M3Card style={styles.card}>
      <DetailHead icon="wifi" title="Wi-Fi" on statusText="Connected" />
      <View>
        <M3Divider inset={18} />
        <InfoRow label="IP address" value={device.ip ?? '—'} mono />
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
