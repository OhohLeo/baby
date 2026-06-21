import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Card, Text, Button, useTheme } from 'react-native-paper';
import { Device } from '@/types/device';
import TransportTag from './TransportTag';
import StatusDot from './StatusDot';

type DeviceCardProps = {
  device: Device;
  onConnect?: () => void;
  onDisconnect?: () => void;
  isConnecting?: boolean;
};

const DeviceCard: React.FC<DeviceCardProps> = ({
  device,
  onConnect,
  onDisconnect,
  isConnecting,
}) => {
  const theme = useTheme();

  return (
    <Card style={[styles.card, { backgroundColor: theme.colors.surface }]} mode="elevated">
      <Card.Content>
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <StatusDot connected={device.connected} />
            <Text variant="titleLarge" style={[styles.title, { color: theme.colors.onSurface }]}>
              {device.name}
            </Text>
          </View>
          <TransportTag transport={device.transport} />
        </View>
        {device.connected && (
          <View style={styles.info}>
            {device.ssid && (
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                {device.ssid}
              </Text>
            )}
            {device.ip && (
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                {device.ip}
              </Text>
            )}
          </View>
        )}
        <View style={styles.actions}>
          {device.connected ? (
            <Button mode="outlined" onPress={onDisconnect} disabled={isConnecting}>
              Disconnect
            </Button>
          ) : (
            <Button mode="contained" onPress={onConnect} loading={isConnecting}>
              Connect
            </Button>
          )}
        </View>
      </Card.Content>
    </Card>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    margin: 8,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontWeight: '500',
  },
  info: {
    marginBottom: 12,
    gap: 4,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
});

export default DeviceCard;
