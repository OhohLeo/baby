import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import M3Card from './M3Card';
import ConnectionIcons from './ConnectionIcons';

type DeviceCardProps = {
  device: Device;
};

const DeviceCard: React.FC<DeviceCardProps> = ({ device }) => {
  const t = useThemeTokens();

  return (
    <M3Card elevated style={styles.card} contentStyle={styles.content}>
      <View style={styles.row}>
        <ConnectionIcons
          btState={device.btState}
          wifiState={device.wifiState}
          httpRetrying={device.httpRetrying}
          size={22}
        />
        <Text
          style={[
            styles.address,
            device.transport === 'bluetooth' ? styles.name : styles.mono,
            { color: t.onSurface },
          ]}
          numberOfLines={1}
        >
          {device.transport === 'bluetooth'
            ? device.wifiState === 'connected' || device.wifiState === 'error'
              ? (device.ip ?? device.name ?? '—')
              : (device.name ?? '—')
            : device.wifiState === 'connected' || device.wifiState === 'error'
              ? (device.ip ?? '—')
              : '—'}
        </Text>
      </View>
    </M3Card>
  );
};

const styles = StyleSheet.create({
  card: {
    marginBottom: 18,
  },
  content: {
    padding: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  address: {
    flex: 1,
    fontSize: 16,
    fontWeight: '500',
  },
  mono: {
    fontFamily: 'monospace',
    letterSpacing: 0.2,
  },
  name: {
    fontFamily: 'normal',
    letterSpacing: 0,
  },
});

export default DeviceCard;
