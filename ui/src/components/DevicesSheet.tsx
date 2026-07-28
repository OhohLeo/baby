import React, { useState } from 'react';
import {
  View,
  StyleSheet,
  Pressable,
  ScrollView,
  Modal,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { Device } from '@/types/device';
import type { NotifyPayload } from '@/types/notification';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useNotificationsStore } from '@/stores/notifications-store';
import { createShadow } from '@/utils/shadow';
import DevicesList from './DevicesList';
import DevicesAdd from './DevicesAdd';
import WifiSetup from './WifiSetup';

type DevicesSheetProps = {
  visible: boolean;
  onClose: () => void;
};

const SHEET_CHROME_HEIGHT = 76;

const DevicesSheet: React.FC<DevicesSheetProps> = ({ visible, onClose }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { height: windowHeight } = useWindowDimensions();
  const scrollMaxHeight = windowHeight * 0.88 - SHEET_CHROME_HEIGHT;
  const { devices, setSelectedDevice } = useDevicesPanel();
  const push = useNotificationsStore((state) => state.push);
  const [view, setView] = useState<'list' | 'add'>('list');
  // Empty list skips straight to add — no empty-state placeholder.
  const effectiveView = devices.length === 0 ? 'add' : view;

  const handleNotify = ({ kind, message }: NotifyPayload) => {
    push(kind, message);
  };

  const handleClose = () => {
    setView('list');
    onClose();
  };

  const handleAddNew = () => setView('add');

  const handleBack = () => {
    setView('list');
  };

  const handleSelect = (device: Device) => {
    setSelectedDevice(device);
    handleClose();
  };

  // First bluetooth device that has paired but still needs Wi-Fi provisioning
  // (btState connected, wifiState not yet connected). Feature: Smart Wi-Fi
  // configuration over BLE — WifiSetup drives scan/connect (or SoftAP start)
  // and learns the device's real IP from the `WIFI_READY:` notification.
  const provisioningDevice = devices.find(
    (d) => d.transport === 'bluetooth' && d.btState === 'connected' && d.wifiState !== 'connected',
  );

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
        {/* The scrim is the only way to dismiss the sheet — label it so the tap
            target is reachable by assistive tech (and by E2E selectors). */}
        <Pressable
          style={[styles.scrim, { backgroundColor: t.scrim }]}
          onPress={handleClose}
          accessibilityLabel={translate('nav.closeDevices')}
        />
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
              {effectiveView === 'list' ? translate('nav.yourDevices') : translate('nav.addDevice')}
            </Text>
            {effectiveView === 'list' ? (
              <Pressable
                onPress={handleAddNew}
                accessibilityLabel={translate('devicesSheet.addDeviceLabel')}
                style={[styles.closeButton, { backgroundColor: t.primaryCont, borderRadius: 18 }]}
              >
                <Icon source={mapIcon('add')} size={20} color={t.primary} />
              </Pressable>
            ) : devices.length > 0 ? (
              <Pressable
                onPress={handleBack}
                accessibilityLabel={translate('nav.back')}
                style={[styles.closeButton, { backgroundColor: t.surface2 }]}
              >
                <Icon source={mapIcon('arrow_back')} size={20} color={t.onSurfaceVar} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            style={[styles.scroll, { maxHeight: scrollMaxHeight }]}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {effectiveView === 'list' && (
              <>
                {provisioningDevice && (
                  <WifiSetup device={provisioningDevice} onNotify={handleNotify} />
                )}
                <DevicesList onSelect={handleSelect} onNotify={handleNotify} />
              </>
            )}
            {effectiveView === 'add' && <DevicesAdd onDone={handleBack} onNotify={handleNotify} />}
          </ScrollView>
        </View>
      </View>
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
});

export default DevicesSheet;
