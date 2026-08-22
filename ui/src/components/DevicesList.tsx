import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Icon } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import * as ble from '@/services/ble';
import { connectDeviceWithSnackbar } from '@/utils/connect-device';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import type { NotifyPayload } from '@/types/notification';
import DeviceRow from './DeviceRow';

type DevicesListProps = {
  onSelect: (device: Device) => void;
  onNotify: (payload: NotifyPayload) => void;
};

const DevicesList: React.FC<DevicesListProps> = ({ onSelect, onNotify }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { devices, selectedDevice, removeDevice, updateDevice } = useDevicesPanel();

  const handleSelect = (device: Device) => {
    // Keyed on connection mode (exclusive-energy-modes): Wi-Fi-mode devices are judged
    // by their HTTP link, Bluetooth mode by the BLE session — matching the branch
    // `connectDevice` itself will take. (`handleRemove`/`handleDisconnect`
    // below stay on the `transport` identity axis on purpose: whether a BLE
    // handle ever existed is about how the device was added, not its mode.)
    const needsConnect = isWifiMode(connectionModeOf(device))
      ? !device.connected
      : device.btState !== 'connected' && device.btState !== 'connecting';

    if (needsConnect) {
      connectDeviceWithSnackbar(device, { updateDevice, onNotify, translate });
    }

    onSelect(device);
  };

  // Removal must also tear the link down. `forgetWebDevice` only releases the
  // web GATT handle, so on native the link (and anything driving it) outlived
  // the row the user just deleted.
  const handleRemove = (device: Device) => {
    removeDevice(device.id);
    void (async () => {
      if (device.transport !== 'wifi') {
        try {
          await ble.disconnect(device.id);
        } catch {
          // best-effort — the link may already be down
        }
      }
      await ble.forgetWebDevice(device.id);
    })();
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
    onNotify({
      kind: 'disconnected',
      message: translate('devicesSheet.disconnectedMessage', { name: device.short }),
    });
  };

  return (
    <>
      {devices.map((device) => (
        <DeviceRow
          key={device.id}
          device={device}
          selected={selectedDevice?.id === device.id}
          onPress={() => handleSelect(device)}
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
              ) : null}
              <Pressable
                onPress={() => handleRemove(device)}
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
      ))}
    </>
  );
};

const styles = StyleSheet.create({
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
