import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import * as ble from '@/services/ble';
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

  // BLE devices pair over GATT; Wi-Fi devices (added by mDNS or manual IP, whose
  // ids are synthetic `mdns-`/`manual-` strings rather than BLE peripheral ids)
  // keep the HTTP reachability check — handing those ids to `pairDevice` would
  // always reject.
  const connectOverWifi = async (device: Device) => {
    const target = device.ip ? `http://${device.ip}` : undefined;
    const ok = await fetchHealth(target);
    if (!ok) {
      throw new Error(translate('devicesSheet.connectionFailed'));
    }
    updateDevice(device.id, { connected: true, wifiState: 'connected' });
  };

  const connectOverBle = async (device: Device) => {
    await ble.pairDevice(device.id);
    // Only the BLE link is established here — `wifiState` is left alone rather
    // than claiming a Wi-Fi link that was never brought up or verified.
    updateDevice(device.id, { paired: true, connected: true, btState: 'connected' });
  };

  const handleConnect = async (device: Device) => {
    try {
      if (device.transport === 'wifi') {
        await connectOverWifi(device);
      } else {
        await connectOverBle(device);
      }
      onSnackbar(translate('devicesSheet.connectedMessage', { name: device.short }));
    } catch (err) {
      // Connect failure leaves the device in the list (feature.md §2) — but tell
      // the user, otherwise the button appears to do nothing at all.
      console.warn('Device connect failed', err);
      const message =
        err instanceof Error ? err.message : translate('devicesSheet.connectionFailed');
      onSnackbar(translate('devicesSheet.connectionFailedMessage', { message }));
    }
  };

  const handleDisconnect = async (device: Device) => {
    // §6 teardown order: flipping `paired` false drives the `useLogStreaming`
    // effect's cleanup (unsubscribe + buffer clear) in the Settings Logs
    // section. Here we reset device state, best-effort emit STOP, then tear
    // down the BLE link.
    updateDevice(device.id, {
      paired: false,
      connected: false,
      btState: 'disconnected',
      wifiState: 'disconnected',
    });
    if (device.transport !== 'wifi') {
      try {
        await ble.stopLogStreaming(device.id);
      } catch {
        // best-effort STOP opcode — link may already be down
      }
      try {
        await ble.disconnect(device.id);
      } catch {
        // best-effort disconnect
      }
    }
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
