import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import StatusDot from './StatusDot';
import M3Card from './M3Card';

type DeviceCardProps = {
  device: Device;
};

const DeviceCard: React.FC<DeviceCardProps> = ({ device }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();

  return (
    <M3Card elevated style={styles.card} contentStyle={styles.content}>
      <View style={styles.row}>
        <Text
          style={[
            styles.address,
            device.transport === 'bluetooth' ? styles.name : styles.mono,
            { color: t.onSurface },
          ]}
          numberOfLines={1}
        >
          {device.transport === 'bluetooth' ? device.name || '—' : (device.ip ?? '—')}
        </Text>
        <View
          style={[
            styles.statusPill,
            { backgroundColor: device.connected ? t.secCont : t.surface2 },
          ]}
        >
          <StatusDot connected={device.connected} pulse={device.connected} size={7} />
          <Text
            style={[styles.statusText, { color: device.connected ? t.onSecCont : t.onSurfaceVar }]}
          >
            {device.connected ? translate('common.connected') : translate('common.disconnected')}
          </Text>
        </View>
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
    justifyContent: 'space-between',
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
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '500',
  },
});

export default DeviceCard;
