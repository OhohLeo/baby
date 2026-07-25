import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { Text, Button, Icon } from 'react-native-paper';
import { Device as BleDevice } from 'react-native-ble-plx';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useBleScan } from '@/hooks/use-ble-scan';
import { useMdnsScan } from '@/hooks/use-mdns-scan';
import { createDeviceFromBle, createDeviceFromWifi } from '@/utils/device-helpers';
import { connectDeviceWithSnackbar } from '@/utils/connect-device';
import { fetchHealth } from '@/services/http';
import { Device } from '@/types/device';
import type { NotifyPayload } from '@/types/notification';
import DeviceRow from './DeviceRow';
import ManualEntry from './ManualEntry';

type AddTab = 'network' | 'bluetooth';

type DevicesAddProps = {
  onDone: () => void;
  onNotify: (payload: NotifyPayload) => void;
};

const DevicesAdd: React.FC<DevicesAddProps> = ({ onDone, onNotify }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { addDevice, updateDevice } = useDevicesPanel();
  const {
    devices: bleDevices,
    scanning: bleScanning,
    error: bleScanError,
    supported: bleSupported,
    startScan: startBleScan,
    stopScan: stopBleScan,
  } = useBleScan();
  const {
    devices: mdnsDevices,
    scanning: mdnsScanning,
    supported: mdnsSupported,
    startScan: startMdnsScan,
    stopScan: stopMdnsScan,
  } = useMdnsScan();
  const [tab, setTab] = useState<AddTab | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  useEffect(() => {
    if (tab === null) {
      stopBleScan();
      stopMdnsScan();
      return;
    }

    if (tab === 'bluetooth') {
      stopMdnsScan();
      if (bleSupported) {
        startBleScan();
      }
    } else {
      stopBleScan();
      if (mdnsSupported) {
        startMdnsScan();
      }
    }
    return () => {
      stopBleScan();
      stopMdnsScan();
    };
    // Scan helpers are stable service wrappers; re-run only when tab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, bleSupported, mdnsSupported]);

  const connectAfterAdd = (device: Device) => {
    connectDeviceWithSnackbar(device, { updateDevice, onNotify, translate });
  };

  const handleAddBle = (bleDevice: BleDevice) => {
    const device = createDeviceFromBle(
      bleDevice.id,
      bleDevice.name ?? bleDevice.localName ?? 'ESP32',
      bleDevice.id,
      bleDevice.rssi ?? undefined,
    );
    // Mark connecting immediately so the list row blinks while GATT pairing
    // continues in the background after we switch back to the devices list.
    addDevice({ ...device, btState: 'connecting' });
    onDone();
    connectAfterAdd(device);
  };

  const handleAddMdns = (host: string, name: string, ip?: string) => {
    const device = createDeviceFromWifi(`mdns-${host}`, name, host, ip);
    addDevice(device);
    onDone();
    connectAfterAdd(device);
  };

  const handleAddManual = async (target: string) => {
    if (!target) return;
    setIsAdding(true);
    try {
      const ok = await fetchHealth(target);
      if (!ok) {
        onNotify({
          kind: 'connection_failed',
          message: translate('devicesSheet.connectionFailedTarget', { target }),
        });
        return;
      }
      const host = target.replace(/^https?:\/\//, '').split('/')[0];
      const device = createDeviceFromWifi(`manual-${host}`, host, host, host);
      addDevice({ ...device, connected: true, wifiState: 'connected' });
      onNotify({
        kind: 'connected',
        message: translate('devicesSheet.connectedMessage', { name: device.short }),
      });
      onDone();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : translate('devicesSheet.connectionFailed');
      onNotify({
        kind: 'connection_failed',
        message: translate('devicesSheet.connectionFailedMessage', { message }),
      });
    } finally {
      setIsAdding(false);
    }
  };

  const scanning = tab === 'bluetooth' ? bleScanning : tab === 'network' ? mdnsScanning : false;
  const foundCount =
    tab === 'bluetooth' ? bleDevices.length : tab === 'network' ? mdnsDevices.length : 0;

  const rescan = () => {
    if (tab === 'bluetooth') {
      stopBleScan();
      startBleScan();
    } else {
      stopMdnsScan();
      startMdnsScan();
    }
  };

  return (
    <>
      <View style={[styles.segment, { borderColor: t.outline }]}>
        {(
          [
            ['network', 'wifi', translate('common.wifi')],
            ['bluetooth', 'bluetooth', translate('common.bluetooth')],
          ] as const
        ).map(([id, icon, label]) => {
          const active = tab === id;
          return (
            <Pressable
              key={id}
              onPress={() => setTab(id)}
              accessibilityLabel={label}
              style={[
                styles.segmentButton,
                { backgroundColor: active ? t.secCont : 'transparent' },
              ]}
            >
              <Icon
                source={mapIcon(icon)}
                size={18}
                color={active ? t.onSecCont : t.onSurfaceVar}
              />
              <Text style={[styles.segmentLabel, { color: active ? t.onSecCont : t.onSurfaceVar }]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {tab === null && (
        <Text style={[styles.addHint, { color: t.onSurfaceVar }]}>
          {translate('devicesSheet.addHint')}
        </Text>
      )}

      {tab === 'network' && <ManualEntry onAdd={handleAddManual} isAdding={isAdding} />}

      {tab !== null && (
        <View style={styles.scanHeader}>
          {scanning ? (
            <ActivityIndicator size={18} color={t.primary} />
          ) : (
            <Icon
              source={mapIcon(tab === 'network' ? 'wifi' : 'bluetooth')}
              size={18}
              color={t.primary}
            />
          )}
          <Text style={[styles.scanTitle, { color: t.onSurface }]}>
            {scanning
              ? tab === 'network'
                ? translate('devicesSheet.scanningNetwork')
                : translate('devicesSheet.scanningBle')
              : translate('devicesSheet.found', { count: foundCount })}
          </Text>
          <View style={styles.spacer} />
          {!scanning && (tab === 'bluetooth' ? bleSupported : mdnsSupported) && (
            <Pressable onPress={rescan} style={styles.rescan}>
              <Icon source={mapIcon('refresh')} size={18} color={t.primary} />
              <Text style={[styles.rescanText, { color: t.primary }]}>
                {translate('common.rescan')}
              </Text>
            </Pressable>
          )}
        </View>
      )}

      {tab === 'bluetooth' && !bleSupported && (
        <Text style={[styles.unsupportedHint, { color: t.onSurfaceVar }]}>
          {bleScanError ?? translate('devicesSheet.bleUnsupported')}
        </Text>
      )}
      {tab === 'network' && !mdnsSupported && (
        <Text style={[styles.unsupportedHint, { color: t.onSurfaceVar }]}>
          {translate('devicesSheet.networkUnsupported')}
        </Text>
      )}

      {tab === 'bluetooth' &&
        bleDevices.map((bleDevice) => (
          <View key={bleDevice.id} style={styles.foundRow}>
            <DeviceRow
              device={createDeviceFromBle(
                bleDevice.id,
                bleDevice.name ?? bleDevice.localName ?? 'ESP32',
                bleDevice.id,
                bleDevice.rssi ?? undefined,
              )}
              trailing={
                <Button
                  mode="contained-tonal"
                  compact
                  icon={mapIcon('add')}
                  onPress={() => handleAddBle(bleDevice)}
                  buttonColor={t.secCont}
                  textColor={t.onSecCont}
                >
                  {translate('common.add')}
                </Button>
              }
            />
          </View>
        ))}

      {tab === 'network' &&
        mdnsDevices.map((mdnsDevice) => {
          const ip = mdnsDevice.addresses[0];
          return (
            <View key={`${mdnsDevice.host}:${mdnsDevice.port}`} style={styles.foundRow}>
              <DeviceRow
                device={createDeviceFromWifi(mdnsDevice.host, mdnsDevice.name, mdnsDevice.host, ip)}
                trailing={
                  <Button
                    mode="contained-tonal"
                    compact
                    icon={mapIcon('add')}
                    onPress={() => handleAddMdns(mdnsDevice.host, mdnsDevice.name, ip)}
                    buttonColor={t.secCont}
                    textColor={t.onSecCont}
                  >
                    {translate('common.add')}
                  </Button>
                }
              />
              <Text style={[styles.foundMeta, { color: t.onSurfaceVar }]}>
                {ip ?? mdnsDevice.host} · {translate('devicesSheet.httpSuffix')}
              </Text>
            </View>
          );
        })}
    </>
  );
};

const styles = StyleSheet.create({
  segment: {
    flexDirection: 'row',
    marginHorizontal: 8,
    marginBottom: 10,
    borderWidth: 1,
    borderRadius: 22,
    overflow: 'hidden',
  },
  segmentButton: {
    flex: 1,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  segmentLabel: {
    fontSize: 14,
    fontWeight: '500',
  },
  addHint: {
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 8,
  },
  scanHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  scanTitle: {
    fontSize: 14,
    fontWeight: '500',
  },
  spacer: {
    flex: 1,
  },
  rescan: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rescanText: {
    fontSize: 13,
    fontWeight: '500',
  },
  foundRow: {
    marginBottom: 4,
  },
  foundMeta: {
    fontSize: 12,
    paddingLeft: 70,
    paddingBottom: 8,
    fontFamily: 'monospace',
  },
  unsupportedHint: {
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 14,
    paddingBottom: 12,
  },
});

export default DevicesAdd;
