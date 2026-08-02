import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { Text, Button, TextInput, Menu } from 'react-native-paper';
import { Device } from '@/types/device';
import type { NotifyPayload } from '@/types/notification';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { fetchHealth, fetchStatus } from '@/services/http';
import * as ble from '@/services/ble';
import { SOFTAP_SSID, SOFTAP_PASSWORD, WIFI_CONNECT_TIMEOUT_MS } from '@/constants/ble';
import { mapIcon } from '@/constants/icons';
import {
  autoRescanDelayMs,
  clearedProvisionedState,
  connectedDeviceUpdate,
  httpRetryDeviceHooks,
  statusSyncUpdate,
  wifiReachabilityErrorUpdate,
  WIFI_AUTO_RESCAN_MAX,
} from '@/utils/wifi-provisioning';

/**
 * Phase of the provisioning flow.
 * - scanning / selecting / connecting — Station path (default).
 * - starting — SoftAP spinner after the user taps “Use device hotspot”.
 * - softap — SoftAP credentials shown while waiting for host reachability.
 * - done / failed — terminal (failed triggers a bounded auto-rescan with backoff).
 */
type ProvisioningPhase =
  'scanning' | 'selecting' | 'connecting' | 'starting' | 'softap' | 'done' | 'failed';

type PendingMode = 'sta' | 'ap';

type WifiSetupProps = {
  device: Device;
  onNotify: (payload: NotifyPayload) => void;
};

/**
 * Wi-Fi provisioning surface — feature: Smart Wi-Fi configuration over BLE.
 *
 * Default path: one-shot `SCAN_WIFI`, render `NETWORKS:` SSIDs in a Paper
 * `Menu`, collect a password, then `CONNECT:`. SoftAP (`START_AP`) is an
 * explicit fallback CTA — not auto-started from host NetInfo.
 *
 * `WIFI_READY:<ip>` immediately paints a green Wi-Fi glyph + IP. Host
 * `fetchHealth` (shared HTTP timeout + retry policy) confirms HTTP: success
 * keeps green and latches SoftAP transport; failure flips the glyph red
 * without clearing association. While retries are in flight a green spinner
 * appears beside the Wi-Fi icon. `WIFI_FAILED` / connect timeout still clear
 * state and auto-rescan (bounded + backoff).
 *
 * Every interactive element carries an `accessibilityLabel` and NO `testID`.
 */
const WifiSetup: React.FC<WifiSetupProps> = ({ device, onNotify }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();

  const [phase, setPhase] = useState<ProvisioningPhase>('scanning');
  const [ssids, setSsids] = useState<string[]>([]);
  const [selectedSsid, setSelectedSsid] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  // Password is muted (hidden) by default; eye toggle reveals it.
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  // Tracks whether the in-flight provisioning write was CONNECT (sta) or START_AP.
  // Ref for handlers (effect subscription must not go stale); state for SoftAP UI.
  const pendingModeRef = useRef<PendingMode>('sta');
  const [pendingMode, setPendingMode] = useState<PendingMode>('sta');
  const setMode = useCallback((mode: PendingMode) => {
    pendingModeRef.current = mode;
    setPendingMode(mode);
  }, []);
  // Avoid stacking failure notifications when auto-rescan itself fails.
  const failingRef = useRef(false);
  // Bounded auto-rescan with backoff — avoids RF hammering when health fails
  // while the device stays associated (coex/ARP issues).
  const failCountRef = useRef(0);
  const rescanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearConnectTimeout = useCallback(() => {
    if (timeoutRef.current !== null) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const clearRescanTimer = useCallback(() => {
    if (rescanTimerRef.current !== null) {
      clearTimeout(rescanTimerRef.current);
      rescanTimerRef.current = null;
    }
  }, []);

  const clearProvisionedState = useCallback(() => {
    updateDevice(device.id, clearedProvisionedState());
  }, [device.id, updateDevice]);

  const startScan = useCallback(() => {
    setPhase('scanning');
    setSsids([]);
    setSelectedSsid('');
    setPassword('');
    setPasswordVisible(false);
    void ble.scanWifi(device.id).catch(() => {
      // Scan write failed — surface failed UI with a manual rescan affordance.
      setPhase('failed');
    });
  }, [device.id]);

  const handleFailed = useCallback(
    (notify: boolean) => {
      if (failingRef.current) {
        return;
      }
      failingRef.current = true;
      clearConnectTimeout();
      clearRescanTimer();
      clearProvisionedState();
      if (notify) {
        onNotify({ kind: 'connection_failed', message: translate('wifi.failed') });
      }
      failCountRef.current += 1;
      if (failCountRef.current > WIFI_AUTO_RESCAN_MAX) {
        setPhase('failed');
        setSsids([]);
        setSelectedSsid('');
        failingRef.current = false;
        return;
      }
      setPhase('scanning');
      setSsids([]);
      setSelectedSsid('');
      const delay = autoRescanDelayMs(failCountRef.current);
      rescanTimerRef.current = setTimeout(() => {
        rescanTimerRef.current = null;
        void ble
          .scanWifi(device.id)
          .catch(() => {
            setPhase('failed');
          })
          .finally(() => {
            failingRef.current = false;
          });
      }, delay);
    },
    [clearConnectTimeout, clearProvisionedState, clearRescanTimer, device.id, onNotify, translate],
  );

  const armConnectTimeout = useCallback(() => {
    clearConnectTimeout();
    timeoutRef.current = setTimeout(() => {
      handleFailed(true);
    }, WIFI_CONNECT_TIMEOUT_MS);
  }, [clearConnectTimeout, handleFailed]);

  const handleReachabilityFailed = useCallback(
    (ip: string, mode: PendingMode) => {
      // Device is associated — keep IP / green→red glyph; do not auto-rescan.
      updateDevice(device.id, {
        ...wifiReachabilityErrorUpdate(),
        ip,
        // SoftAP keeps transport idle so credentials stay mounted.
        ...(mode === 'sta' ? { currentTransport: 'wifi_sta' as const } : {}),
      });
      onNotify({
        kind: 'connection_failed',
        message: translate('wifi.reachabilityFailed', { name: device.short, ip }),
      });
      if (mode === 'ap') {
        setPhase('softap');
      } else {
        setPhase('done');
      }
      failCountRef.current = 0;
    },
    [device.id, device.short, onNotify, translate, updateDevice],
  );

  const handleReady = useCallback(
    async (ip: string) => {
      clearConnectTimeout();
      const mode = pendingModeRef.current;
      // Device associated: green Wi-Fi glyph immediately. SoftAP omits
      // currentTransport so WifiSetup (credentials) stays mounted.
      updateDevice(device.id, connectedDeviceUpdate(ip, mode, { omitTransport: mode === 'ap' }));
      onNotify({
        kind: 'connected',
        message: translate('wifi.connectedWithIp', { name: device.short, ip }),
      });

      if (mode === 'ap') {
        setPhase('softap');
      } else {
        setPhase('connecting');
      }

      try {
        const retryHooks = httpRetryDeviceHooks(device.id, updateDevice);
        const ok = await fetchHealth(`http://${ip}`, retryHooks);
        if (!ok) {
          console.warn('WifiSetup: GET /health failed after WIFI_READY retries', { ip, mode });
          handleReachabilityFailed(ip, mode);
          return;
        }

        // SoftAP: latch wifi_ap now that the host can reach the SoftAP.
        updateDevice(device.id, connectedDeviceUpdate(ip, mode));

        try {
          const status = await fetchStatus(`http://${ip}`, retryHooks);
          updateDevice(device.id, statusSyncUpdate(status));
        } catch {
          // Health OK but /status failed — keep association, paint red.
          console.warn('WifiSetup: GET /status failed after health', { ip });
          updateDevice(device.id, wifiReachabilityErrorUpdate());
          onNotify({
            kind: 'connection_failed',
            message: translate('wifi.reachabilityFailed', { name: device.short, ip }),
          });
          setPhase(mode === 'ap' ? 'softap' : 'done');
          return;
        }

        setPhase('done');
        failCountRef.current = 0;
      } catch {
        handleReachabilityFailed(ip, mode);
      }
    },
    [
      clearConnectTimeout,
      device.id,
      device.short,
      handleReachabilityFailed,
      onNotify,
      translate,
      updateDevice,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    const sub = ble.subscribeWifiProvisioning(device.id, {
      onNetworks: (list) => {
        failingRef.current = false;
        failCountRef.current = 0;
        setSsids(list);
        setPhase('selecting');
      },
      onReady: (ip) => {
        void handleReady(ip);
      },
      onFailed: () => {
        handleFailed(true);
      },
    });

    // Await Status CCCD before SCAN_WIFI — otherwise NETWORKS: can race past an
    // unsubscribed characteristic (firmware logs: NETWORKS notify then subscribe).
    void sub.ready.then(() => {
      if (cancelled) {
        return;
      }
      startScan();
    });

    return () => {
      cancelled = true;
      sub.remove();
      clearConnectTimeout();
      clearRescanTimer();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id]);

  const handleConnect = () => {
    if (!selectedSsid || !password) {
      return;
    }
    setMode('sta');
    setPhase('connecting');
    armConnectTimeout();
    void ble.connectWifi(device.id, selectedSsid, password).catch(() => handleFailed(true));
  };

  const handleUseHotspot = () => {
    setMode('ap');
    setPhase('starting');
    armConnectTimeout();
    void ble.startAccessPoint(device.id).catch(() => handleFailed(true));
  };

  const handleScanRetry = () => {
    failingRef.current = false;
    failCountRef.current = 0;
    clearRescanTimer();
    startScan();
  };

  const surfacePrimary = t.primary;
  const showStationForm =
    phase === 'selecting' || phase === 'connecting' || phase === 'done' || phase === 'failed';
  const showHotspotCta = phase === 'selecting' || phase === 'failed' || phase === 'softap';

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

      {phase === 'starting' && (
        <View style={styles.row}>
          <ActivityIndicator size={18} color={surfacePrimary} />
          <Text style={[styles.statusText, { color: t.onSurfaceVar }]}>
            {translate('wifi.startingHotspot')}
          </Text>
        </View>
      )}

      {phase === 'failed' && (
        <View style={styles.column}>
          <Text style={[styles.failText, { color: t.onSurfaceVar }]}>
            {translate('wifi.failed')}
          </Text>
          <Pressable
            onPress={handleScanRetry}
            style={styles.retryRow}
            accessibilityLabel={translate('common.rescan')}
          >
            <Text style={[styles.retryText, { color: surfacePrimary }]}>
              {translate('common.rescan')}
            </Text>
          </Pressable>
        </View>
      )}

      {(phase === 'softap' || (phase === 'done' && pendingMode === 'ap')) && (
        <View style={styles.column}>
          <Text style={[styles.instructionText, { color: t.onSurfaceVar }]}>
            {translate('wifi.hotspotInstructions')}
          </Text>
          <Text style={[styles.instructionText, { color: t.onSurfaceVar }]}>
            {translate('wifi.hotspotReachabilityHint')}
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

      {showStationForm && phase !== 'failed' && (
        <View style={styles.column}>
          {ssids.length === 0 ? (
            <View style={styles.column}>
              <Text style={[styles.failText, { color: t.onSurfaceVar }]}>
                {translate('wifi.noNetworks')}
              </Text>
              <Pressable
                onPress={handleScanRetry}
                style={styles.retryRow}
                accessibilityLabel={translate('common.rescan')}
              >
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
            secureTextEntry={!passwordVisible}
            mode="outlined"
            accessibilityLabel={translate('wifi.password')}
            placeholder={translate('wifi.password')}
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
            right={
              <TextInput.Icon
                icon={mapIcon(passwordVisible ? 'eye' : 'eye_off')}
                color={passwordVisible ? t.onSurfaceVar : t.outline}
                onPress={() => setPasswordVisible((v) => !v)}
                accessibilityLabel={
                  passwordVisible ? translate('wifi.hidePassword') : translate('wifi.showPassword')
                }
                forceTextInputFocus={false}
              />
            }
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

      {showHotspotCta && phase !== 'softap' && (
        <Button
          mode="text"
          onPress={handleUseHotspot}
          accessibilityLabel={translate('wifi.useHotspot')}
        >
          {translate('wifi.useHotspot')}
        </Button>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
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
