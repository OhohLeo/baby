import React, { useEffect, useRef, useState } from 'react';
import { View, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { Text, Button, TextInput, Menu } from 'react-native-paper';
import { Device } from '@/types/device';
import type { NotifyPayload } from '@/types/notification';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useNetworkStatus } from '@/hooks/use-network-status';
import { fetchHealth } from '@/services/http';
import * as ble from '@/services/ble';
import { SOFTAP_SSID, SOFTAP_PASSWORD, WIFI_CONNECT_TIMEOUT_MS } from '@/constants/ble';

/**
 * Phase of the provisioning flow. `connecting` covers both the Station
 * `CONNECT:` write and the SoftAP `START_AP` write — the next Status
 * notification (`WIFI_READY:` / `WIFI_FAILED`, or the client-side timeout)
 * advances the state machine. `starting` is the SoftAP-only spinner before
 * the first Status notification.
 */
type ProvisioningPhase = 'scanning' | 'selecting' | 'connecting' | 'starting' | 'done' | 'failed';

type WifiSetupProps = {
  device: Device;
  onNotify: (payload: NotifyPayload) => void;
};

/**
 * Wi-Fi provisioning surface — feature: Smart Wi-Fi configuration over BLE.
 *
 * Station path (host on Wi-Fi/ethernet): one-shot `SCAN_WIFI` write, render
 * the returned `NETWORKS:` SSIDs in a Paper `Menu`, collect a password, then
 * `CONNECT:`. The app MUST tolerate a truncated SSID list (gatt-profile.yaml
 * lines 77-92) — it renders the list as-is with no "incomplete" indicator.
 *
 * SoftAP path (host on cellular/offline): immediate `START_AP` write and a
 * credentials card showing `SOFTAP_SSID` / `SOFTAP_PASSWORD` (`baby` /
 * `babypassword`) so the user can join the device's access point on their
 * phone. No app-side password entry.
 *
 * Result handling: `WIFI_READY:<ip>` → `updateDevice({ ip, wifiState:
 * 'connected', connected: true })` (dropping the hardcoded `192.168.4.1`
 * from `createDeviceBle`), then `fetchHealth('http://' + ip)` for the
 * post-connect reachability check, then a `connected` notification. `WIFI_FAILED`
 * (or a `WIFI_CONNECT_TIMEOUT_MS` client timeout — a device that resets
 * mid-connect never notifies) → a `connection_failed` notification via the
 * existing notification center. No Snackbar — the repo's
 * `connectDeviceWithSnackbar` name is misleading; the app has no toast.
 *
 * Every interactive element carries an `accessibilityLabel` and NO `testID`
 * — the repo defines zero testIDs, and Maestro (text matcher) + Playwright
 * (`getByLabel` → `aria-label`) both depend on that.
 */
const WifiSetup: React.FC<WifiSetupProps> = ({ device, onNotify }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();
  const { prefersStationMode } = useNetworkStatus();

  const [phase, setPhase] = useState<ProvisioningPhase>(
    prefersStationMode ? 'scanning' : 'starting',
  );
  const [ssids, setSsids] = useState<string[]>([]);
  const [selectedSsid, setSelectedSsid] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [menuOpen, setMenuOpen] = useState(false);

  // Client-side connect timeout (feature.md §2 Error-handling). A device that
  // resets mid-connect never notifies; arming a `WIFI_CONNECT_TIMEOUT_MS`
  // timer when the connect/START_AP write fires guarantees a terminal
  // transition. Cleared on any terminal transition.
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearConnectTimeout = () => {
    if (timeoutRef.current !== null) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };
  const armConnectTimeout = () => {
    clearConnectTimeout();
    timeoutRef.current = setTimeout(() => {
      handleFailed();
    }, WIFI_CONNECT_TIMEOUT_MS);
  };

  const handleFailed = () => {
    clearConnectTimeout();
    setPhase('failed');
    onNotify({ kind: 'connection_failed', message: translate('wifi.failed') });
  };

  // Result handlers — driven by `subscribeWifiProvisioning`.
  const handleReady = async (ip: string) => {
    clearConnectTimeout();
    updateDevice(device.id, { ip, wifiState: 'connected', connected: true });
    try {
      const ok = await fetchHealth(`http://${ip}`);
      if (ok) {
        setPhase('done');
        onNotify({
          kind: 'connected',
          message: translate('devicesSheet.connectedMessage', { name: device.short }),
        });
      } else {
        handleFailed();
      }
    } catch {
      handleFailed();
    }
  };

  // Subscribe to the provisioning Status stream for the lifetime of the
  // component. `onNetworks` populates the dropdown; `onReady` carries the
  // device's real IP (single first-`:` slice so an IPv6 lease survives);
  // `onFailed` is the success-path failure token or the timeout fallback.
  useEffect(() => {
    const sub = ble.subscribeWifiProvisioning(device.id, {
      onNetworks: (list) => {
        setSsids(list);
        setPhase('selecting');
      },
      onReady: (ip) => {
        void handleReady(ip);
      },
      onFailed: () => {
        handleFailed();
      },
    });
    return () => {
      sub.remove();
      clearConnectTimeout();
    };
    // `device.id` is stable for the lifetime of the mounted device; the
    // handlers close over the current `device.short` for the notification.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id]);

  // Kick off the decision-tree on mount: Station path triggers a scan, the
  // SoftAP path starts the AP immediately.
  useEffect(() => {
    if (prefersStationMode) {
      void ble.scanWifi(device.id).catch(() => handleFailed());
    } else {
      armConnectTimeout();
      void ble.startAccessPoint(device.id).catch(() => handleFailed());
    }
    return clearConnectTimeout;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefersStationMode, device.id]);

  const handleConnect = () => {
    if (!selectedSsid || !password) {
      return;
    }
    setPhase('connecting');
    armConnectTimeout();
    void ble.connectWifi(device.id, selectedSsid, password).catch(() => handleFailed());
  };

  const handleScanRetry = () => {
    setPhase('scanning');
    setSsids([]);
    setSelectedSsid('');
    void ble.scanWifi(device.id).catch(() => handleFailed());
  };

  const surfacePrimary = t.primary;

  if (prefersStationMode) {
    return (
      <View style={styles.container}>
        {phase === 'scanning' && (
          <View style={styles.row}>
            <ActivityIndicator size={18} color={surfacePrimary} />
            <Text style={[styles.statusText, { color: t.onSurfaceVar }]}>
              {translate('wifi.scanning')}
            </Text>
          </View>
        )}

        {phase === 'failed' && (
          <View style={styles.column}>
            <Text style={[styles.failText, { color: t.onSurfaceVar }]}>
              {translate('wifi.failed')}
            </Text>
            <Pressable onPress={handleScanRetry} style={styles.retryRow}>
              <Text style={[styles.retryText, { color: surfacePrimary }]}>
                {translate('common.rescan')}
              </Text>
            </Pressable>
          </View>
        )}

        {(phase === 'selecting' || phase === 'connecting' || phase === 'done') && (
          <View style={styles.column}>
            {ssids.length === 0 ? (
              <View style={styles.column}>
                <Text style={[styles.failText, { color: t.onSurfaceVar }]}>
                  {translate('wifi.noNetworks')}
                </Text>
                <Pressable onPress={handleScanRetry} style={styles.retryRow}>
                  <Text style={[styles.retryText, { color: surfacePrimary }]}>
                    {translate('common.rescan')}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <Menu
                visible={menuOpen}
                onDismiss={() => setMenuOpen(false)}
                anchor={
                  <Pressable
                    onPress={() => setMenuOpen(true)}
                    accessibilityLabel={translate('wifi.selectNetwork')}
                    style={[styles.dropdownAnchor, { borderColor: t.outline }]}
                  >
                    <Text
                      style={[
                        styles.dropdownText,
                        { color: selectedSsid ? t.onSurface : t.onSurfaceVar },
                      ]}
                    >
                      {selectedSsid || translate('wifi.selectNetwork')}
                    </Text>
                  </Pressable>
                }
              >
                {ssids.map((ssid) => (
                  <Menu.Item
                    key={ssid}
                    title={ssid}
                    onPress={() => {
                      setSelectedSsid(ssid);
                      setMenuOpen(false);
                    }}
                  />
                ))}
              </Menu>
            )}

            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              mode="outlined"
              accessibilityLabel={translate('wifi.password')}
              placeholder={translate('wifi.password')}
              style={styles.input}
              autoCapitalize="none"
              autoCorrect={false}
            />

            {phase === 'connecting' ? (
              <View style={styles.row}>
                <ActivityIndicator size={18} color={surfacePrimary} />
                <Text style={[styles.statusText, { color: t.onSurfaceVar }]}>
                  {translate('wifi.connecting')}
                </Text>
              </View>
            ) : (
              <Button
                mode="contained"
                onPress={handleConnect}
                disabled={!selectedSsid || !password || phase === 'done'}
                accessibilityLabel={translate('common.connect')}
              >
                {translate('common.connect')}
              </Button>
            )}
          </View>
        )}
      </View>
    );
  }

  // SoftAP path — host on cellular / offline.
  return (
    <View style={styles.container}>
      {phase === 'starting' && (
        <View style={styles.row}>
          <ActivityIndicator size={18} color={surfacePrimary} />
          <Text style={[styles.statusText, { color: t.onSurfaceVar }]}>
            {translate('wifi.startingHotspot')}
          </Text>
        </View>
      )}
      {phase === 'failed' && (
        <Text style={[styles.failText, { color: t.onSurfaceVar }]}>{translate('wifi.failed')}</Text>
      )}
      {(phase === 'done' || phase === 'starting') && (
        <View style={styles.column}>
          <Text style={[styles.instructionText, { color: t.onSurfaceVar }]}>
            {translate('wifi.hotspotInstructions')}
          </Text>
          <View style={[styles.credentialsCard, { borderColor: t.outline }]}>
            <Text style={[styles.credLabel, { color: t.onSurfaceVar }]}>
              {translate('wifi.network')}
            </Text>
            <Text style={[styles.credValue, { color: t.onSurface }]}>{SOFTAP_SSID}</Text>
            <Text style={[styles.credLabel, { color: t.onSurfaceVar }]}>
              {translate('wifi.password')}
            </Text>
            <Text style={[styles.credValue, { color: t.onSurface }]}>{SOFTAP_PASSWORD}</Text>
          </View>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  column: {
    gap: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  statusText: {
    fontSize: 14,
    fontWeight: '500',
  },
  failText: {
    fontSize: 14,
    lineHeight: 20,
  },
  instructionText: {
    fontSize: 13,
    lineHeight: 18,
  },
  dropdownAnchor: {
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 14,
    paddingHorizontal: 14,
  },
  dropdownText: {
    fontSize: 14,
  },
  input: {
    backgroundColor: 'transparent',
  },
  retryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  retryText: {
    fontSize: 13,
    fontWeight: '500',
  },
  credentialsCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    gap: 4,
  },
  credLabel: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  credValue: {
    fontSize: 14,
    fontFamily: 'monospace',
  },
});

export default WifiSetup;
