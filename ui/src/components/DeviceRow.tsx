import React from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import { Device } from '@/types/device';
import TransportTag from './TransportTag';
import StatusDot from './StatusDot';

type DeviceRowProps = {
  device: Device;
  onPress?: () => void;
};

const DeviceRow: React.FC<DeviceRowProps> = ({ device, onPress }) => {
  const theme = useTheme();

  return (
    <TouchableOpacity
      style={[styles.row, { borderBottomColor: theme.colors.outlineVariant }]}
      onPress={onPress}
    >
      <StatusDot connected={device.connected} />
      <View style={styles.info}>
        <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
          {device.name}
        </Text>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {device.connected ? 'Connected' : 'Disconnected'}
        </Text>
      </View>
      <TransportTag transport={device.transport} />
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    gap: 12,
  },
  info: {
    flex: 1,
  },
});

export default DeviceRow;
