import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { Device, ConnectionPhase } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import DetailHead from './DetailHead';
import InfoRow from './InfoRow';
import M3Card from './M3Card';
import M3Divider from './M3Divider';

type WifiSectionProps = {
  device: Device;
  linkActive: boolean;
  phase: ConnectionPhase | null;
};

const WifiSection: React.FC<WifiSectionProps> = ({ device, linkActive, phase }) => {
  const t = useThemeTokens();
  const wifiBusy = phase === 'wifi';
  const wifiOn = device.connected || (linkActive && phase !== 'detecting');
  const wifiStatus = wifiBusy ? 'Connecting' : device.connected ? 'Connected' : 'Off';

  return (
    <M3Card style={styles.card}>
      <DetailHead icon="wifi" title="Wi-Fi" on={wifiOn} busy={wifiBusy} statusText={wifiStatus} />
      {wifiOn ? (
        <View>
          <M3Divider inset={18} />
          <InfoRow label="Network (SSID)" value={device.ssid ?? '—'} mono />
          <M3Divider inset={18} />
          <InfoRow
            label="IP address"
            value={device.connected ? (device.ip ?? '—') : '—'}
            muted={!device.connected}
            mono
          />
          <M3Divider inset={18} />
          <InfoRow
            label="Signal (RSSI)"
            value={device.connected ? (device.wifiRssi ?? '—') : '—'}
            muted={!device.connected}
            mono
          />
          <M3Divider inset={18} />
          <InfoRow
            label="Link speed"
            value={device.connected ? (device.linkSpeed ?? '—') : '—'}
            muted={!device.connected}
            mono
          />
          <M3Divider inset={18} />
          <InfoRow label="Security" value={device.security ?? '—'} mono />
        </View>
      ) : (
        <Text style={[styles.offNote, { color: t.onSurfaceVar }]}>
          Not connected — connect the device to view the link.
        </Text>
      )}
    </M3Card>
  );
};

const styles = StyleSheet.create({
  card: {
    marginBottom: 16,
  },
  offNote: {
    paddingHorizontal: 18,
    paddingBottom: 16,
    fontSize: 13,
    lineHeight: 18,
  },
});

export default WifiSection;
