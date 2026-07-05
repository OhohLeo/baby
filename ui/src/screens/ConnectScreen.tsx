import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Banner, Button, Card, Text } from 'react-native-paper';
import type { Device } from 'react-native-ble-plx';
import { useBleConnection } from '@/hooks/use-ble-connection';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { BLE_FIRMWARE_REVISION_E2E, BLE_PAYLOAD_TOKENS } from '@/constants/ble';

const DEVICE_NAME = 'baby';

export default function ConnectScreen() {
  if (Platform.OS !== 'android') {
    return <AndroidOnlyCard />;
  }
  return <ConnectScreenAndroid />;
}

function AndroidOnlyCard() {
  const t = useThemeTokens();
  return (
    <View style={[styles.center, { backgroundColor: t.bg }]}>
      <Card style={styles.card} accessibilityLabel="Connect screen">
        <Card.Title title="Connect screen" />
        <Card.Content>
          <Text>This feature is Android-only.</Text>
        </Card.Content>
      </Card>
    </View>
  );
}

function ConnectScreenAndroid() {
  const t = useThemeTokens();
  const { state, devices, startScan, connectDevice, sendPing, disconnectDevice } =
    useBleConnection();

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: t.bg }]}
      contentContainerStyle={styles.content}
    >
      <Card style={styles.card} accessibilityLabel="Connect screen">
        <Card.Title title="Connect screen" />
        <Card.Content>
          {state.kind === 'idle' && <IdleState onStartScan={startScan} />}

          {state.kind === 'scanning' && <ScanningState />}

          {state.kind === 'connecting' && <ConnectingState />}

          {state.kind === 'discovering' && <ConnectingState />}

          {state.kind === 'deviceNotFound' && <DeviceNotFoundState onRetry={startScan} />}

          {state.kind === 'error' && (
            <ErrorState reason={state.reason} onRetry={startScan} onGrantPermissions={startScan} />
          )}

          {state.kind === 'connected' && (
            <ConnectedState state={state} onSendPing={sendPing} onDisconnect={disconnectDevice} />
          )}

          {state.kind === 'scanning' && devices.length > 0 && (
            <DeviceList devices={devices} onSelect={connectDevice} />
          )}
        </Card.Content>
      </Card>
    </ScrollView>
  );
}

function IdleState({ onStartScan }: { onStartScan: () => void }) {
  return (
    <Button
      mode="contained"
      onPress={onStartScan}
      accessibilityLabel="Start scan"
      style={styles.button}
    >
      Start scan
    </Button>
  );
}

function ScanningState() {
  return (
    <View style={styles.row}>
      <ActivityIndicator />
      <Text accessibilityLabel="Scanning" style={styles.statusText}>
        Scanning…
      </Text>
    </View>
  );
}

function ConnectingState() {
  return (
    <View style={styles.row}>
      <ActivityIndicator />
      <Text accessibilityLabel="Connecting" style={styles.statusText}>
        Connecting…
      </Text>
    </View>
  );
}

function DeviceNotFoundState({ onRetry }: { onRetry: () => void }) {
  return (
    <Banner accessibilityLabel="Device not found" visible>
      No baby device found nearby.
      <Button onPress={onRetry} accessibilityLabel="Retry">
        Retry
      </Button>
    </Banner>
  );
}

function ErrorState({
  reason,
  onRetry,
  onGrantPermissions,
}: {
  reason:
    'permission_denied' | 'scan_failed' | 'connect_failed' | 'discover_failed' | 'read_failed';
  onRetry: () => void;
  onGrantPermissions: () => void;
}) {
  if (reason === 'permission_denied') {
    return (
      <Banner accessibilityLabel="Permission required" visible>
        BLE and Location permissions are required.
        <Button onPress={onGrantPermissions} accessibilityLabel="Grant permissions">
          Grant permissions
        </Button>
      </Banner>
    );
  }
  return (
    <Banner accessibilityLabel="Disconnected" visible>
      Connection error: {reason}.
      <Button onPress={onRetry} accessibilityLabel="Retry">
        Retry
      </Button>
    </Banner>
  );
}

function DeviceList({
  devices,
  onSelect,
}: {
  devices: Device[];
  onSelect: (device: Device) => void;
}) {
  return (
    <View style={styles.deviceList}>
      {devices.map((device) => (
        <Button
          key={device.id}
          mode="outlined"
          onPress={() => onSelect(device)}
          accessibilityLabel={DEVICE_NAME}
          style={styles.button}
        >
          {DEVICE_NAME}
        </Button>
      ))}
    </View>
  );
}

function ConnectedState({
  state,
  onSendPing,
  onDisconnect,
}: {
  state: {
    kind: 'connected';
    firmwareRevision: string;
    linkReady: boolean;
    lastPing: string | null;
    lastPong: string | null;
    roundTripOk: boolean;
  };
  onSendPing: () => void;
  onDisconnect: () => void;
}) {
  return (
    <View>
      <Text accessibilityLabel="Connected" style={styles.statusText}>
        Connected
      </Text>

      <Text accessibilityLabel="Firmware Revision: baby-fw-1.0.0">
        Firmware Revision: {state.firmwareRevision || BLE_FIRMWARE_REVISION_E2E}
      </Text>

      <Text>{BLE_PAYLOAD_TOKENS.LINK_READY}</Text>

      <Button
        mode="contained"
        onPress={onSendPing}
        disabled={!state.linkReady}
        accessibilityLabel="Send PING"
        style={styles.button}
      >
        Send PING
      </Button>

      {state.lastPing && <Text>{BLE_PAYLOAD_TOKENS.PING}</Text>}
      {state.lastPong && <Text>{BLE_PAYLOAD_TOKENS.PONG}</Text>}
      {state.roundTripOk && (
        <Banner accessibilityLabel="Round-trip OK" visible>
          Round-trip OK
        </Banner>
      )}

      <Button
        mode="outlined"
        onPress={onDisconnect}
        accessibilityLabel="Disconnect"
        style={styles.button}
      >
        Disconnect
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 40,
  },
  card: {
    marginBottom: 16,
  },
  button: {
    marginTop: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginVertical: 8,
  },
  statusText: {
    fontSize: 16,
    fontWeight: '500',
  },
  deviceList: {
    marginTop: 8,
    gap: 4,
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
});
