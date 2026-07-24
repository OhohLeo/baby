import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useConnection } from '@/hooks/use-connection';
import { fetchHealth } from '@/services/http';
import DeviceRow from './DeviceRow';

type DevicesListProps = {
  onSelect: (device: Device) => void;
  onSnackbar: (message: string) => void;
};

const DevicesList: React.FC<DevicesListProps> = ({ onSelect, onSnackbar }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { devices, selectedDevice, removeDevice, updateDevice } = useDevicesPanel();
  const { disconnect } = useConnection();

  const handleConnect = async (device: Device) => {
    if (device.ip) {
      try {
        const ok = await fetchHealth(`http://${device.ip}`);
        if (ok) {
          const transportKey = device.transport === 'bluetooth' ? 'btState' : 'wifiState';
          updateDevice(device.id, {
            connected: true,
            [transportKey]: 'connected',
          });
          onSnackbar(translate('devicesSheet.connectedMessage', { name: device.short }));
          return;
        }
      } catch {}
    }
  };

  const handleDisconnect = async (device: Device) => {
    await disconnect(device.id);
    updateDevice(device.id, {
      connected: false,
      btState: 'disconnected',
      wifiState: 'disconnected',
    });
    onSnackbar(translate('devicesSheet.disconnectedMessage', { name: device.short }));
  };

  return (
    <>
      {devices.length > 0 ? (
        devices.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            selected={selectedDevice?.id === device.id}
            onPress={() => onSelect(device)}
            trailing={
              <View style={styles.actionsRow}>
                {device.connected ? (
                  <Pressable
                    onPress={() => handleDisconnect(device)}
                    style={[styles.actionButton, { backgroundColor: t.surface2 }]}
                    accessibilityLabel={translate('nav.disconnectDevice', {
                      name: device.name,
                    })}
                  >
                    <Icon source={mapIcon('link_off')} size={18} color={t.onSurfaceVar} />
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={() => handleConnect(device)}
                    style={[styles.actionButton, { backgroundColor: t.primaryCont }]}
                    accessibilityLabel={translate('nav.connectDevice', {
                      name: device.name,
                    })}
                  >
                    <Icon source={mapIcon('power')} size={18} color={t.primary} />
                  </Pressable>
                )}
                <Pressable
                  onPress={() => removeDevice(device.id)}
                  style={[styles.actionButton, { backgroundColor: t.errorCont }]}
                  accessibilityLabel={translate('nav.deleteDevice', {
                    name: device.name,
                  })}
                >
                  <Icon source={mapIcon('delete')} size={18} color={t.error} />
                </Pressable>
              </View>
            }
          />
        ))
      ) : (
        <Text style={[styles.emptyHint, { color: t.onSurfaceVar }]}>
          {translate('devicesSheet.noDevices')}
        </Text>
      )}
    </>
  );
};

const styles = StyleSheet.create({
  emptyHint: {
    fontSize: 14,
    lineHeight: 20,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default DevicesList;
