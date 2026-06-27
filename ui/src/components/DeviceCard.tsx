import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, Button, Icon } from 'react-native-paper';
import { Device, ConnectionPhase } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';
import TransportTag from './TransportTag';
import StatusDot from './StatusDot';
import ConnectSteps from './ConnectSteps';
import M3Card from './M3Card';
import M3Divider from './M3Divider';

type DeviceCardProps = {
  device: Device;
  linkActive: boolean;
  phase: ConnectionPhase | null;
  onConnect?: () => void;
  onDisconnect?: () => void;
  isConnecting?: boolean;
};

const DeviceCard: React.FC<DeviceCardProps> = ({
  device,
  linkActive,
  phase,
  onConnect,
  onDisconnect,
  isConnecting,
}) => {
  const t = useThemeTokens();
  const isBluetooth = device.transport === 'bluetooth';

  return (
    <M3Card elevated style={styles.card} contentStyle={styles.content}>
      <View style={styles.header}>
        <View
          style={[
            styles.iconTile,
            { backgroundColor: device.connected ? t.primaryCont : t.surface2 },
          ]}
        >
          <Icon
            source={mapIcon(device.icon)}
            size={28}
            color={device.connected ? t.onPrimaryCont : t.onSurfaceVar}
          />
        </View>
        <View style={styles.headerText}>
          <Text style={[styles.name, { color: t.onSurface }]} numberOfLines={1}>
            {device.name}
          </Text>
          <View style={styles.metaRow}>
            <Text style={[styles.type, { color: t.onSurfaceVar }]}>{device.type}</Text>
            <TransportTag transport={device.transport} />
          </View>
        </View>
      </View>

      <M3Divider />

      {linkActive && phase ? (
        <ConnectSteps phase={phase} transport={device.transport} />
      ) : (
        <View style={styles.actionsRow}>
          <View
            style={[
              styles.statusPill,
              { backgroundColor: device.connected ? t.secCont : t.surface2 },
            ]}
          >
            <StatusDot connected={device.connected} pulse={device.connected} size={9} />
            <Text
              style={[
                styles.statusText,
                { color: device.connected ? t.onSecCont : t.onSurfaceVar },
              ]}
            >
              {device.connected ? 'Connected' : 'Disconnected'}
            </Text>
          </View>
          <View style={styles.spacer} />
          {device.connected ? (
            <Button
              mode="text"
              icon={mapIcon('link_off')}
              onPress={onDisconnect}
              disabled={isConnecting}
              textColor={t.primary}
            >
              Disconnect
            </Button>
          ) : (
            <Button
              mode="contained"
              icon={mapIcon('power')}
              onPress={onConnect}
              loading={isConnecting}
              disabled={isConnecting}
              buttonColor={t.primary}
              textColor={t.onPrimary}
            >
              Connect
            </Button>
          )}
        </View>
      )}

      {isBluetooth && !device.connected && !linkActive && (
        <View style={styles.infoRow}>
          <Icon source={mapIcon('info')} size={16} color={t.onSurfaceVar} />
          <Text style={[styles.infoText, { color: t.onSurfaceVar }]}>
            Bluetooth is used only to start the Wi-Fi link.
          </Text>
        </View>
      )}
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginBottom: 18,
  },
  iconTile: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 18,
    fontWeight: '500',
    lineHeight: 22,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
  },
  type: {
    fontSize: 13,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 16,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 32,
    paddingHorizontal: 14,
    borderRadius: 10,
  },
  statusText: {
    fontSize: 13,
    fontWeight: '500',
  },
  spacer: {
    flex: 1,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 14,
  },
  infoText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },
});

export default DeviceCard;
