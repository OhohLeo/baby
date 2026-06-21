import React, { useState } from 'react';
import { View, ScrollView, StyleSheet } from 'react-native';
import { Text, Card, Button, useTheme, Switch } from 'react-native-paper';
import DeviceCard from '@/components/DeviceCard';
import PermissionBanner from '@/components/PermissionBanner';
import ConnectSteps from '@/components/ConnectSteps';
import WifiCredentialsDialog from '@/components/WifiCredentialsDialog';
import { useDevices } from '@/hooks/use-devices';
import { useConnection } from '@/hooks/use-connection';
import { usePermissions } from '@/hooks/use-permissions';
import { useThemePreference } from '@/hooks/use-theme-preference';

const SettingsScreen = () => {
  const theme = useTheme();
  const { devices, selectedDevice, setSelectedDevice } = useDevices();
  const { phase, error, connect, disconnect } = useConnection();
  const { hasPermissions, requestPermissions } = usePermissions();
  const { isDark, setPreference } = useThemePreference();
  const [isConnecting, setIsConnecting] = useState(false);
  const [credentialsVisible, setCredentialsVisible] = useState(false);

  const handleConnect = () => {
    if (!selectedDevice) return;
    setCredentialsVisible(true);
  };

  const handleSubmitCredentials = async (ssid: string, password: string) => {
    if (!selectedDevice) return;
    setCredentialsVisible(false);
    setIsConnecting(true);
    try {
      await connect(selectedDevice, 'STA', ssid, password);
    } catch (err) {
      console.error('Connection failed:', err);
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (!selectedDevice) return;
    await disconnect(selectedDevice.id);
  };

  return (
    <ScrollView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <WifiCredentialsDialog
        visible={credentialsVisible}
        onDismiss={() => setCredentialsVisible(false)}
        onSubmit={handleSubmitCredentials}
      />
      <PermissionBanner visible={!hasPermissions} onGrant={requestPermissions} />

      {selectedDevice ? (
        <DeviceCard
          device={selectedDevice}
          onConnect={handleConnect}
          onDisconnect={handleDisconnect}
          isConnecting={isConnecting}
        />
      ) : (
        <Card style={[styles.card, { backgroundColor: theme.colors.surface }]}>
          <Card.Content>
            <Text variant="titleLarge" style={{ color: theme.colors.onSurface }}>
              No Device Selected
            </Text>
            <Text
              variant="bodyMedium"
              style={{ color: theme.colors.onSurfaceVariant, marginTop: 8 }}
            >
              Select a device from the list to get started.
            </Text>
          </Card.Content>
        </Card>
      )}

      {isConnecting && selectedDevice && (
        <Card style={[styles.card, { backgroundColor: theme.colors.surface }]}>
          <Card.Content>
            <ConnectSteps phase={phase} isBluetooth={selectedDevice.transport === 'bluetooth'} />
          </Card.Content>
        </Card>
      )}

      {error && (
        <Card style={[styles.card, { backgroundColor: theme.colors.errorContainer }]}>
          <Card.Content>
            <Text variant="bodyMedium" style={{ color: theme.colors.onErrorContainer }}>
              {error}
            </Text>
          </Card.Content>
        </Card>
      )}

      <Card style={[styles.card, { backgroundColor: theme.colors.surface }]}>
        <Card.Content>
          <View style={styles.row}>
            <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
              Dark Mode
            </Text>
            <Switch
              value={isDark}
              onValueChange={(value) => setPreference(value ? 'dark' : 'light')}
            />
          </View>
        </Card.Content>
      </Card>

      <Card style={[styles.card, { backgroundColor: theme.colors.surface }]}>
        <Card.Content>
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 8 }}>
            Devices ({devices.length})
          </Text>
          {devices.length === 0 ? (
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              No devices added yet.
            </Text>
          ) : (
            devices.map((device) => (
              <Button
                key={device.id}
                mode="text"
                onPress={() => setSelectedDevice(device)}
                style={styles.deviceButton}
              >
                {device.name}
              </Button>
            ))
          )}
        </Card.Content>
      </Card>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  card: {
    borderRadius: 20,
    margin: 8,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  deviceButton: {
    alignItems: 'flex-start',
  },
});

export default SettingsScreen;
