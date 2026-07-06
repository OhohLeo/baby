import { useCallback, useEffect, useRef, useState } from 'react';
import type { Device, Subscription } from 'react-native-ble-plx';
import * as ble from '@/services/ble';
import { requestBlePermissions } from '@/services/ble-permissions';
import { BLE_PAYLOAD_TOKENS } from '@/constants/ble';
import { useBleScan } from '@/hooks/use-ble-scan';

const SCAN_WINDOW_MS = 10_000;

export type ConnectErrorReason =
  'permission_denied' | 'scan_failed' | 'connect_failed' | 'discover_failed' | 'read_failed';

export type ConnectState =
  | { kind: 'idle' }
  | { kind: 'scanning' }
  | { kind: 'deviceNotFound' }
  | { kind: 'connecting' }
  | { kind: 'discovering' }
  | {
      kind: 'connected';
      firmwareRevision: string;
      linkReady: boolean;
      lastPing: string | null;
      lastPong: string | null;
      roundTripOk: boolean;
    }
  | { kind: 'error'; reason: ConnectErrorReason };

export function useBleConnection() {
  const [state, setState] = useState<ConnectState>({ kind: 'idle' });
  const [connectedDeviceId, setConnectedDeviceId] = useState<string | null>(null);
  const { devices, scanning, startScan: scanStart, stopScan } = useBleScan();

  const statusSubscription = useRef<Subscription | null>(null);
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const devicesRef = useRef<Device[]>(devices);

  // Keep devicesRef in sync without writing a ref during render (the
  // `react-hooks/refs` rule forbids that). The scan-window timeout reads
  // devicesRef.current long after this effect runs on every scan iteration.
  useEffect(() => {
    devicesRef.current = devices;
  }, [devices]);

  const clearScanTimer = useCallback(() => {
    if (scanTimer.current) {
      clearTimeout(scanTimer.current);
      scanTimer.current = null;
    }
  }, []);

  const teardownSubscription = useCallback(() => {
    if (statusSubscription.current) {
      statusSubscription.current.remove();
      statusSubscription.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearScanTimer();
      teardownSubscription();
      if (connectedDeviceId) {
        ble.disconnect(connectedDeviceId).catch(() => {});
      }
    };
  }, [clearScanTimer, teardownSubscription, connectedDeviceId]);

  const startScan = useCallback(async () => {
    setState({ kind: 'scanning' });
    const permission = await requestBlePermissions();
    if (!permission.granted) {
      setState({ kind: 'error', reason: 'permission_denied' });
      return;
    }
    try {
      scanStart();
      clearScanTimer();
      scanTimer.current = setTimeout(() => {
        setState((prev) => {
          if (prev.kind === 'scanning' && devicesRef.current.length === 0) {
            stopScan();
            return { kind: 'deviceNotFound' };
          }
          return prev;
        });
      }, SCAN_WINDOW_MS);
    } catch {
      setState({ kind: 'error', reason: 'scan_failed' });
    }
  }, [scanStart, stopScan, clearScanTimer]);

  const connectDevice = useCallback(
    async (device: Device) => {
      clearScanTimer();
      stopScan();
      setState({ kind: 'connecting' });
      try {
        await ble.connect(device.id);
        setConnectedDeviceId(device.id);
        setState({ kind: 'discovering' });
        const firmwareRevision = await ble.readFirmwareRevision(device.id);
        statusSubscription.current = ble.subscribeStatusTokens(device.id, (token) => {
          if (token === BLE_PAYLOAD_TOKENS.LINK_READY) {
            setState((prev) => (prev.kind === 'connected' ? { ...prev, linkReady: true } : prev));
          } else if (token === BLE_PAYLOAD_TOKENS.PONG) {
            setState((prev) =>
              prev.kind === 'connected' ? { ...prev, lastPong: token, roundTripOk: true } : prev,
            );
          }
        });
        setState({
          kind: 'connected',
          firmwareRevision,
          linkReady: false,
          lastPing: null,
          lastPong: null,
          roundTripOk: false,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : '';
        const reason: ConnectErrorReason = /read|firmware/i.test(message)
          ? 'read_failed'
          : 'connect_failed';
        if (connectedDeviceId) {
          ble.disconnect(connectedDeviceId).catch(() => {});
        }
        setConnectedDeviceId(null);
        setState({ kind: 'error', reason });
      }
    },
    [clearScanTimer, stopScan, connectedDeviceId],
  );

  const sendPing = useCallback(async () => {
    if (!connectedDeviceId || state.kind !== 'connected' || !state.linkReady) {
      return;
    }
    try {
      await ble.writePing(connectedDeviceId);
      setState((prev) =>
        prev.kind === 'connected' ? { ...prev, lastPing: BLE_PAYLOAD_TOKENS.PING } : prev,
      );
    } catch {
      setState({ kind: 'error', reason: 'connect_failed' });
    }
  }, [connectedDeviceId, state]);

  const disconnectDevice = useCallback(async () => {
    teardownSubscription();
    clearScanTimer();
    if (connectedDeviceId) {
      try {
        await ble.disconnect(connectedDeviceId);
      } catch {
        // ignore — return to idle regardless
      }
    }
    setConnectedDeviceId(null);
    setState({ kind: 'idle' });
  }, [teardownSubscription, clearScanTimer, connectedDeviceId]);

  return {
    state,
    devices,
    scanning,
    startScan,
    connectDevice,
    sendPing,
    disconnectDevice,
  };
}
