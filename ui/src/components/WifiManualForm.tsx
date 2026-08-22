import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { Button, Text, TextInput } from 'react-native-paper';
import type { Device } from '@/types/device';
import type { NotifyPayload } from '@/types/notification';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { fetchHealth, fetchStatus } from '@/services/http';
import * as ble from '@/services/ble';
import {
  WIFI_CONNECT_TIMEOUT_MS,
  WIFI_SCAN_MAX_ATTEMPTS,
  WIFI_SCAN_RESPONSE_TIMEOUT_MS,
} from '@/constants/ble';
import { mapIcon } from '@/constants/icons';
import {
  autoRescanDelayMs,
  clearedProvisionedState,
  connectedDeviceUpdate,
  connectionModeWifiUpdate,
  connectionSwitchFailedUpdate,
  httpRetryDeviceHooks,
  statusSyncUpdate,
  wifiReachabilityErrorUpdate,
  WIFI_AUTO_RESCAN_MAX,
} from '@/utils/wifi-provisioning';

type WifiManualFormProps = {
  device: Device;
  onNotify: (payload: NotifyPayload) => void;
  /** The user submitted a network — the modal swaps the form for the step list. */
  onSubmit: () => void;
};

/**
 * Manual Wi-Fi provisioning over BLE — the last resort inside the connection
 * modal, reached only when an automatic switch to Wi-Fi has already failed.
 * Extracted from the former standalone `WifiSetup` Settings section, which was
 * a second, parallel way to establish the very connection the connection picker
 * owns.
 *
 * One-shot `SCAN_WIFI`, the `NETWORKS:` SSIDs in an inline dropdown, a
 * password, then `CONNECT:`. The two automatic routes are NOT reimplemented
 * here — "Retry hotspot" and "Use home Wi-Fi" in the modal both go through
 * `switchToWifi`, so this component owns exactly the one thing that
 * orchestration cannot do: ask the user which network.
 *
 * Progress is reported onto `device.connectionSwitch` like every other leg, so the
 * modal's step list narrates the manual path too. The component stays MOUNTED
 * across the submit (rendering only the scan/select UI, nothing while the
 * switch runs) because it owns the BLE subscription that `WIFI_READY:<ip>`
 * arrives on and the health probe that follows it.
 *
 * Every interactive element carries an `accessibilityLabel` and NO `testID`.
 */
const WifiManualForm: React.FC<WifiManualFormProps> = ({ device, onNotify, onSubmit }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();

  // WHICH Wi-Fi mode this run is establishing. Both walk the identical
  // scan → pick → password → verify path; they differ only in the opcode
  // written and the mode recorded, because the DEVICE cannot tell the two
  // apart either — a phone hotspot is just another network to join.
  //
  // `wifi_hotspot` reaches this form when the user's own Personal Hotspot is
  // already running: Android permits one hotspot at a time, so the app cannot
  // create its own — and should not, because the one already up shares real
  // internet. Picking it from the scan list is the better outcome, not a
  // fallback from a failure.
  const target: 'wifi_hotspot' | 'wifi_network' =
    device.connectionSwitch?.target === 'wifi_hotspot' ? 'wifi_hotspot' : 'wifi_network';

  const [ssids, setSsids] = useState<string[]>([]);
  const [selectedSsid, setSelectedSsid] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  // Password is muted (hidden) by default; eye toggle reveals it.
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scanning, setScanning] = useState(true);
  const [scanFailed, setScanFailed] = useState(false);

  // Avoid stacking failure notifications when auto-rescan itself fails.
  const failingRef = useRef(false);
  // Bounded auto-rescan with backoff — avoids RF hammering when a connect
  // fails while the device stays reachable.
  const failCountRef = useRef(0);
  const rescanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Recovery for a dropped `NETWORKS:` notify: `SCAN_WIFI` is fire-and-forget,
  // so without this the form waits on a reply that a lossy coex window may have
  // eaten and never re-arms. Counts writes in the current scan cycle.
  const scanTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scanAttemptRef = useRef(0);
  // Refs, not state, for anything the BLE callbacks read: the subscription
  // effect is keyed on `device.id` alone (re-subscribing on every keystroke
  // would re-run SCAN_WIFI), so its `onReady` closes over the FIRST render's
  // values. `selectedSsid` in particular would always read empty there, and the
  // network row of the Settings details section would come up blank.
  const submittedRef = useRef(false);
  const selectedSsidRef = useRef('');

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

  const clearScanTimeout = useCallback(() => {
    if (scanTimeoutRef.current !== null) {
      clearTimeout(scanTimeoutRef.current);
      scanTimeoutRef.current = null;
    }
  }, []);

  const scanFailedNow = useCallback(() => {
    clearScanTimeout();
    setScanning(false);
    setScanFailed(true);
  }, [clearScanTimeout]);

  // Arm the wait for `NETWORKS:` after a `SCAN_WIFI` write. On expiry, re-send
  // (bounded by WIFI_SCAN_MAX_ATTEMPTS) — the notify, not the scan, is what
  // gets lost — and only then fall to the failure surface with its Rescan
  // button. `onNetworks` cancels the pending timer. The re-arm after a retry
  // goes through a ref so the callback need not depend on itself.
  const armScanTimeoutRef = useRef<() => void>(() => {});
  const armScanTimeout = useCallback(() => {
    clearScanTimeout();
    scanTimeoutRef.current = setTimeout(() => {
      scanTimeoutRef.current = null;
      if (scanAttemptRef.current >= WIFI_SCAN_MAX_ATTEMPTS) {
        scanFailedNow();
        return;
      }
      scanAttemptRef.current += 1;
      void ble
        .scanWifi(device.id)
        .then(() => armScanTimeoutRef.current())
        .catch(scanFailedNow);
    }, WIFI_SCAN_RESPONSE_TIMEOUT_MS);
  }, [clearScanTimeout, device.id, scanFailedNow]);
  useEffect(() => {
    armScanTimeoutRef.current = armScanTimeout;
  }, [armScanTimeout]);

  const startScan = useCallback(() => {
    clearScanTimeout();
    setScanning(true);
    setScanFailed(false);
    setSsids([]);
    setSelectedSsid('');
    selectedSsidRef.current = '';
    setPassword('');
    setPasswordVisible(false);
    scanAttemptRef.current = 1;
    void ble.scanWifi(device.id).then(armScanTimeout).catch(scanFailedNow);
  }, [armScanTimeout, clearScanTimeout, device.id, scanFailedNow]);

  const handleFailed = useCallback(
    (notify: boolean) => {
      if (failingRef.current) {
        return;
      }
      failingRef.current = true;
      clearConnectTimeout();
      clearRescanTimer();
      clearScanTimeout();
      // Association failed — drop the Wi-Fi paint and put the modal back on its
      // failure surface with this form on screen, which is where a retry starts.
      updateDevice(device.id, {
        ...clearedProvisionedState(),
        ...connectionSwitchFailedUpdate(target, submittedRef.current ? 'bringUp' : 'scanning'),
      });
      submittedRef.current = false;
      if (notify) {
        onNotify({ kind: 'connection_failed', message: translate('wifi.failed') });
      }
      failCountRef.current += 1;
      if (failCountRef.current > WIFI_AUTO_RESCAN_MAX) {
        setScanning(false);
        setScanFailed(true);
        setSsids([]);
        setSelectedSsid('');
        failingRef.current = false;
        return;
      }
      setScanning(true);
      setScanFailed(false);
      setSsids([]);
      setSelectedSsid('');
      const delay = autoRescanDelayMs(failCountRef.current);
      rescanTimerRef.current = setTimeout(() => {
        rescanTimerRef.current = null;
        scanAttemptRef.current = 1;
        void ble
          .scanWifi(device.id)
          // Same NETWORKS:-loss recovery as the initial scan — an
          // association-failure rescan can lose its reply too.
          .then(armScanTimeout)
          .catch(scanFailedNow)
          .finally(() => {
            failingRef.current = false;
          });
      }, delay);
    },
    [
      armScanTimeout,
      clearConnectTimeout,
      clearRescanTimer,
      clearScanTimeout,
      device.id,
      onNotify,
      scanFailedNow,
      target,
      translate,
      updateDevice,
    ],
  );

  /**
   * `WIFI_READY:<ip>` — the device is associated. Deliberately does NOT declare
   * Wi-Fi mode yet: the modal closes on that, and a device that associated but whose
   * HTTP surface never answers is exactly the failure this flow exists to
   * surface. Paint the association, move to the verify row, and let `/health`
   * decide.
   */
  const handleReady = useCallback(
    async (ip: string) => {
      clearConnectTimeout();
      updateDevice(device.id, {
        ...connectedDeviceUpdate(ip, target === 'wifi_hotspot' ? 'hotspot' : 'sta'),
        ssid: selectedSsidRef.current || undefined,
        connectionSwitch: { target, state: 'switching', step: 'verifying' },
      });

      const retryHooks = httpRetryDeviceHooks(device.id, updateDevice);
      const ok = await fetchHealth(`http://${ip}`, retryHooks);
      if (!ok) {
        console.warn('WifiManualForm: GET /health failed after WIFI_READY retries', { ip });
        updateDevice(device.id, {
          ...wifiReachabilityErrorUpdate(),
          ...connectionSwitchFailedUpdate(target, 'verifying'),
        });
        onNotify({
          kind: 'connection_failed',
          message: translate('wifi.reachabilityFailed', { name: device.short, ip }),
        });
        return;
      }

      try {
        const status = await fetchStatus(`http://${ip}`, retryHooks);
        updateDevice(device.id, statusSyncUpdate(status));
      } catch {
        // Health OK but /status failed — the link is proven, so this is not
        // worth failing the switch over; the details section just misses a row.
        console.warn('WifiManualForm: GET /status failed after health', { ip });
      }

      // Proven reachable ⇒ Wi-Fi. Clearing `connectionSwitch` is what resolves the
      // switch and lets the modal run its success hold.
      updateDevice(device.id, connectionModeWifiUpdate(target));
      onNotify({
        kind: 'connected',
        message: translate('wifi.connectedWithIp', { name: device.short, ip }),
      });
      failCountRef.current = 0;
      submittedRef.current = false;
    },
    [clearConnectTimeout, device.id, device.short, onNotify, target, translate, updateDevice],
  );

  useEffect(() => {
    let cancelled = false;
    const sub = ble.subscribeWifiProvisioning(device.id, {
      onNetworks: (list) => {
        clearScanTimeout();
        failingRef.current = false;
        failCountRef.current = 0;
        setScanning(false);
        setScanFailed(false);
        setSsids(list);
        // The scan is done and the choice is now the user's — advance the
        // modal's step list off `scanning`, which otherwise sits spinning on a
        // row that has already finished. `selecting` had no writer before this;
        // it was declared for exactly this moment.
        updateDevice(device.id, (current) =>
          current.connectionSwitch?.state === 'switching' &&
          current.connectionSwitch.step === 'scanning'
            ? {
                connectionSwitch: {
                  target,
                  state: 'switching',
                  step: 'selecting',
                },
              }
            : {},
        );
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
      clearScanTimeout();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id, target]);

  const handleConnect = () => {
    if (!selectedSsid || !password) {
      return;
    }
    submittedRef.current = true;
    onSubmit();
    // Past scanning — a still-pending NETWORKS: wait must not fire mid-connect.
    clearScanTimeout();
    updateDevice(device.id, {
      connectionSwitch: { target, state: 'switching', step: 'requesting' },
    });
    clearConnectTimeout();
    timeoutRef.current = setTimeout(() => handleFailed(true), WIFI_CONNECT_TIMEOUT_MS);
    const write =
      target === 'wifi_hotspot'
        ? ble.startHotspot(device.id, selectedSsid, password)
        : ble.connectWifi(device.id, selectedSsid, password);
    void write.catch(() => handleFailed(true));
  };

  const handleScanRetry = () => {
    failingRef.current = false;
    failCountRef.current = 0;
    clearRescanTimer();
    startScan();
  };

  // Once the credentials are on their way to the device, the modal's step list
  // is the progress surface — leaving the inputs up would offer a second,
  // conflicting one.
  //
  // Gated on the STEP, not merely on `switching`: a household-network switch is
  // now `switching` from its very first moment (scanning is its first step), so
  // hiding on the state alone would hide the form for the whole flow it exists
  // to drive. `scanning` and `selecting` are the two steps the user is inside
  // this form for; everything after them belongs to the list.
  const sw = device.connectionSwitch;
  const userIsChoosing = sw?.step === 'scanning' || sw?.step === 'selecting';
  if (sw?.state === 'switching' && !userIsChoosing) {
    return null;
  }

  return (
    <View style={styles.column}>
      <Text style={[styles.heading, { color: t.onSurface }]}>{translate('wifi.setUp')}</Text>

      {scanning ? (
        <View style={styles.row}>
          <ActivityIndicator size={18} color={t.primary} />
          <Text style={[styles.statusText, { color: t.onSurfaceVar }]}>
            {translate('wifi.scanning')}
          </Text>
        </View>
      ) : null}

      {!scanning && (scanFailed || ssids.length === 0) ? (
        <View style={styles.column}>
          <Text style={[styles.bodyText, { color: t.onSurfaceVar }]}>
            {translate(scanFailed ? 'wifi.failed' : 'wifi.noNetworks')}
          </Text>
          <Pressable
            onPress={handleScanRetry}
            style={styles.retryRow}
            accessibilityLabel={translate('common.rescan')}
          >
            <Text style={[styles.retryText, { color: t.primary }]}>
              {translate('common.rescan')}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {!scanning && !scanFailed && ssids.length > 0 ? (
        <View style={styles.column}>
          {/* Inline dropdown, deliberately NOT react-native-paper's `Menu`:
              Paper renders menu items through a Portal, and with the current
              dependency set that Portal mounts nothing on web (menuOpen is
              true, zero items in the DOM). An inline list needs no Portal, no
              measuring and no backdrop, and behaves identically everywhere —
              which matters doubly here, inside another Portal. */}
          <View>
            <Pressable
              onPress={() => setMenuOpen((open) => !open)}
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
            {menuOpen ? (
              <View style={[styles.dropdownList, { borderColor: t.outline }]}>
                {ssids.map((ssid) => (
                  <Pressable
                    key={ssid}
                    accessibilityLabel={ssid}
                    onPress={() => {
                      setSelectedSsid(ssid);
                      selectedSsidRef.current = ssid;
                      setMenuOpen(false);
                    }}
                    style={styles.dropdownItem}
                  >
                    <Text style={[styles.dropdownText, { color: t.onSurface }]}>{ssid}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>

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

          <Button
            mode="contained"
            onPress={handleConnect}
            disabled={!selectedSsid || !password}
            accessibilityLabel={translate('common.connect')}
          >
            {translate('common.connect')}
          </Button>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  column: {
    gap: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  heading: {
    fontSize: 15,
    fontWeight: '500',
  },
  statusText: {
    fontSize: 14,
    fontWeight: '500',
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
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
  dropdownList: {
    borderWidth: 1,
    borderTopWidth: 0,
    borderBottomLeftRadius: 8,
    borderBottomRightRadius: 8,
    marginTop: -6,
    paddingTop: 6,
  },
  dropdownItem: {
    paddingVertical: 12,
    paddingHorizontal: 14,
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
});

export default WifiManualForm;
