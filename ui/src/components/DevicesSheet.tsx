import React, { useEffect, useState } from 'react';
import {
  View,
  StyleSheet,
  Pressable,
  ScrollView,
  Modal,
  ActivityIndicator,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { Text, Button, Icon, Snackbar } from 'react-native-paper';
import { Device as BleDevice } from 'react-native-ble-plx';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useBleScan } from '@/hooks/use-ble-scan';
import { useMdnsScan } from '@/hooks/use-mdns-scan';
import { useConnection } from '@/hooks/use-connection';
import { createDeviceFromBle, createDeviceFromWifi, formatRssi } from '@/utils/device-helpers';
import { createShadow } from '@/utils/shadow';
import { fetchHealth } from '@/services/http';
import DeviceRow from './DeviceRow';
import ManualEntry from './ManualEntry';
import M3Divider from './M3Divider';

type DevicesSheetProps = {
  visible: boolean;
  onClose: () => void;
};

type AddTab = 'network' | 'bluetooth';

function SheetLabel({ children }: { children: string }) {
  const t = useThemeTokens();
  return <Text style={[styles.sheetLabel, { color: t.onSurfaceVar }]}>{children}</Text>;
}

const SHEET_CHROME_HEIGHT = 76;

const DevicesSheet: React.FC<DevicesSheetProps> = ({ visible, onClose }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { height: windowHeight } = useWindowDimensions();
  const scrollMaxHeight = windowHeight * 0.88 - SHEET_CHROME_HEIGHT;
  const { devices, selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice } =
    useDevicesPanel();
  const { disconnect } = useConnection();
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
  const [snackbar, setSnackbar] = useState('');
  const [isAdding, setIsAdding] = useState(false);

  useEffect(() => {
    if (!visible) {
      stopBleScan();
      stopMdnsScan();
      return;
    }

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
    // Scan helpers are stable service wrappers; re-run only when sheet opens or tab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, tab, bleSupported, mdnsSupported]);

  const handleClose = () => {
    setTab(null);
    onClose();
  };

  const handleSelect = (device: (typeof devices)[0]) => {
    setSelectedDevice(device);
    handleClose();
  };

  const handleAddBle = (bleDevice: BleDevice) => {
    const device = createDeviceFromBle(
      bleDevice.id,
      bleDevice.name ?? bleDevice.localName ?? 'ESP32',
      bleDevice.id,
      bleDevice.rssi ?? undefined,
    );
    addDevice(device);
    handleClose();
  };

  const handleAddMdns = (host: string, name: string, ip?: string) => {
    const device = createDeviceFromWifi(`mdns-${host}`, name, host, ip);
    addDevice(device);
    handleClose();
  };

  const handleAddManual = async (target: string) => {
    if (!target) return;
    setIsAdding(true);
    try {
      const ok = await fetchHealth(target);
      if (!ok) {
        setSnackbar(translate('devicesSheet.connectionFailedTarget', { target }));
        return;
      }
      const host = target.replace(/^https?:\/\//, '').split('/')[0];
      const device = createDeviceFromWifi(`manual-${host}`, host, host, host);
      addDevice({ ...device, connected: true, wifiState: 'connected' });
      handleClose();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : translate('devicesSheet.connectionFailed');
      setSnackbar(translate('devicesSheet.connectionFailedMessage', { message }));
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

  const handleConnect = async (device: (typeof devices)[0]) => {
    if (device.ip) {
      try {
        const ok = await fetchHealth(`http://${device.ip}`);
        if (ok) {
          const transportKey = device.transport === 'bluetooth' ? 'btState' : 'wifiState';
          updateDevice(device.id, {
            connected: true,
            [transportKey]: 'connected',
          });
          setSnackbar(translate('devicesSheet.connectedMessage', { name: device.short }));
          return;
        }
      } catch {}
    }
  };

  const handleDisconnect = async (device: (typeof devices)[0]) => {
    await disconnect(device.id);
    updateDevice(device.id, {
      connected: false,
      btState: 'disconnected',
      wifiState: 'disconnected',
    });
    setSnackbar(translate('devicesSheet.disconnectedMessage', { name: device.short }));
  };

  if (!visible) {
    return null;
  }

  return (
    <Modal
      visible={visible}
      transparent
      // react-native-web has no native animation driver, so Modal's JS-based
      // "slide" animation is unreliable (the sheet can stay hidden even when
      // visible). Skip the animation on web; keep it on native.
      animationType={Platform.OS === 'web' ? 'none' : 'slide'}
      onRequestClose={handleClose}
    >
      <View style={styles.overlay}>
        <Pressable style={[styles.scrim, { backgroundColor: t.scrim }]} onPress={handleClose} />
        <View
          style={[
            styles.sheet,
            { backgroundColor: t.surface },
            createShadow('0px -8px 30px rgba(0, 0, 0, 0.1)'),
          ]}
        >
          <View style={[styles.handle, { backgroundColor: t.outline }]} />
          <View style={styles.sheetHeader}>
            <Text style={[styles.sheetTitle, { color: t.onSurface }]}>
              {translate('devicesSheet.title')}
            </Text>
            <Pressable
              onPress={handleClose}
              accessibilityLabel={translate('nav.closeDevices')}
              style={[styles.closeButton, { backgroundColor: t.surface2 }]}
            >
              <Icon source={mapIcon('close')} size={20} color={t.onSurfaceVar} />
            </Pressable>
          </View>

          <ScrollView
            style={[styles.scroll, { maxHeight: scrollMaxHeight }]}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {devices.length > 0 && (
              <>
                <SheetLabel>{translate('devicesSheet.yourDevices')}</SheetLabel>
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
                ))}
                <M3Divider style={styles.sectionDivider} />
              </>
            )}

            <SheetLabel>{translate('devicesSheet.addDevice')}</SheetLabel>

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
                    {active && <Icon source={mapIcon('check')} size={18} color={t.onSecCont} />}
                    <Icon
                      source={mapIcon(icon)}
                      size={18}
                      color={active ? t.onSecCont : t.onSurfaceVar}
                    />
                    <Text
                      style={[
                        styles.segmentLabel,
                        { color: active ? t.onSecCont : t.onSurfaceVar },
                      ]}
                    >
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
                  <Text style={[styles.foundMeta, { color: t.onSurfaceVar }]}>
                    {translate('devicesSheet.blePrefix')} ·{' '}
                    {formatRssi(bleDevice.rssi ?? undefined)}
                  </Text>
                </View>
              ))}

            {tab === 'network' &&
              mdnsDevices.map((mdnsDevice) => {
                const ip = mdnsDevice.addresses[0];
                return (
                  <View key={`${mdnsDevice.host}:${mdnsDevice.port}`} style={styles.foundRow}>
                    <DeviceRow
                      device={createDeviceFromWifi(
                        mdnsDevice.host,
                        mdnsDevice.name,
                        mdnsDevice.host,
                        ip,
                      )}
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
          </ScrollView>
        </View>
      </View>
      <Snackbar
        visible={!!snackbar}
        onDismiss={() => setSnackbar('')}
        duration={3000}
        elevation={0}
      >
        {snackbar}
      </Snackbar>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  scrim: {
    ...StyleSheet.absoluteFill,
  },
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 12,
  },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 14,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 8,
  },
  sheetTitle: {
    flex: 1,
    fontSize: 22,
    lineHeight: 26,
  },
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  scrollContent: {
    paddingHorizontal: 12,
    paddingBottom: 24,
    flexGrow: 0,
  },
  sheetLabel: {
    fontSize: 12,
    fontWeight: '500',
    letterSpacing: 0.4,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  sectionDivider: {
    marginVertical: 14,
    marginHorizontal: 14,
  },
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

export default DevicesSheet;
