import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { Device, ConnectionPhase } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import DetailHead from './DetailHead';
import InfoRow from './InfoRow';
import M3Card from './M3Card';
import M3Divider from './M3Divider';

type BleSectionProps = {
  device: Device;
  linkActive: boolean;
  phase: ConnectionPhase | null;
};

const BleSection: React.FC<BleSectionProps> = ({ device, linkActive, phase }) => {
  const t = useThemeTokens();
  const isBT = device.transport === 'bluetooth';
  const btBusy = phase === 'detecting';
  const btOn = isBT && (device.connected || linkActive);
  const btStatus = btBusy
    ? 'Scanning'
    : device.connected || phase === 'wifi' || phase === 'done'
      ? 'Paired'
      : 'Off';

  return (
    <M3Card style={styles.card}>
      <DetailHead
        icon="bluetooth"
        title="Bluetooth"
        on={btOn}
        busy={btBusy}
        statusText={btStatus}
      />
      {btOn ? (
        <View>
          <M3Divider inset={18} />
          <InfoRow label="Device name" value={device.name} mono />
          <M3Divider inset={18} />
          <InfoRow label="Address" value={device.mac ?? '—'} mono />
          <M3Divider inset={18} />
          <InfoRow label="Signal (RSSI)" value={device.btRssi ?? '—'} mono />
          <M3Divider inset={18} />
          <InfoRow label="Role" value="Triggers Wi-Fi link" muted />
        </View>
      ) : (
        <Text style={[styles.offNote, { color: t.onSurfaceVar }]}>
          {isBT ? 'Not paired — connect the device to view details.' : 'Not used by this device.'}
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

export default BleSection;
