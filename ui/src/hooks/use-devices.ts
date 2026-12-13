import { useState, useEffect, useCallback } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Device, DevicePatch } from '@/types/device';
import { normalizeDevice } from '@/utils/device-helpers';
import { acquireWifiLock, releaseWifiLock } from '@/services/wifi-lock';

const STORAGE_KEY = '@devices';

async function persistDevices(devices: Device[]) {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(devices));
  } catch (error) {
    console.error('Failed to save devices:', error);
  }
}

export function useDevices() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);

  useEffect(() => {
    const loadDevices = async () => {
      try {
        const stored = await AsyncStorage.getItem(STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored) as Partial<Device>[];
          const normalized = parsed.map((device) =>
            normalizeDevice({
              id: device.id!,
              name: device.name ?? 'ESP32',
              transport: device.transport ?? 'bluetooth',
              ...device,
              // Link state is per-session: a stored device is just a remembered
              // entry, and no BLE pairing or Wi-Fi link survives a relaunch.
              // Persisting it would show a paired device with nothing behind it.
              paired: false,
              connected: false,
              btState: 'disconnected',
              wifiState: 'disconnected',
              // A mode switch in flight never survives a relaunch — clearing
              // it here is what guarantees "no stuck in-progress state".
              // `connectionMode` itself IS persisted (normalizeDevice defaults it).
              connectionSwitch: undefined,
              // The clock state is the device's answer during one session.
              // The whole record is persisted, so a stale one would otherwise
              // survive a relaunch and claim a time nobody re-checked.
              clock: undefined,
            }),
          );
          setDevices(normalized);
        }
      } catch (error) {
        console.error('Failed to load devices:', error);
      }
    };
    loadDevices();
  }, []);

  // Hold the Android Wi-Fi performance lock exactly while some device has a
  // live Wi-Fi link (the Wi-Fi half of `isDeviceReachable`). The bench traced
  // the erratic transfer throughput to CLIENT-side Wi-Fi power save quantising
  // the link to the 102.4 ms beacon interval; the lock turns it off while
  // transfers are possible. Declarative on `devices` — rather than calls at
  // each switch site — so it also covers a relaunch that re-establishes a
  // session, device removal, and every future path that flips `wifiState`.
  useEffect(() => {
    const wifiLinkUp = devices.some((d) => d.ip != null && d.wifiState === 'connected');
    if (wifiLinkUp) {
      acquireWifiLock();
    } else {
      releaseWifiLock();
    }
  }, [devices]);
  useEffect(() => () => releaseWifiLock(), []);

  const addDevice = useCallback((device: Device) => {
    const normalized = normalizeDevice(device);
    setDevices((prev) => {
      const next = [...prev.filter((d) => d.id !== normalized.id), normalized];
      void persistDevices(next);
      return next;
    });
    setSelectedDevice(normalized);
  }, []);

  const removeDevice = useCallback((deviceId: string) => {
    setDevices((prev) => {
      const next = prev.filter((d) => d.id !== deviceId);
      void persistDevices(next);
      return next;
    });
    setSelectedDevice((prev) => (prev?.id === deviceId ? null : prev));
  }, []);

  const updateDevice = useCallback((deviceId: string, updates: DevicePatch) => {
    // Resolved against the CURRENT device inside each updater, which is the
    // whole point of the functional form: a caller holding a stale snapshot
    // (any async orchestration step) can decide based on what is true now.
    const patchOf = (current: Device): Partial<Device> =>
      typeof updates === 'function' ? updates(current) : updates;
    setDevices((prev) => {
      const next = prev.map((d) =>
        d.id === deviceId ? normalizeDevice({ ...d, ...patchOf(d) }) : d,
      );
      void persistDevices(next);
      return next;
    });
    setSelectedDevice((prev) =>
      prev?.id === deviceId ? normalizeDevice({ ...prev, ...patchOf(prev) }) : prev,
    );
  }, []);

  return { devices, selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice };
}
