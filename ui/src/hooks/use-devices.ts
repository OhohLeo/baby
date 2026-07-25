import { useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Device } from '@/types/device';
import { normalizeDevice } from '@/utils/device-helpers';

const STORAGE_KEY = '@devices';

export function useDevices() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);

  const saveDevices = async (newDevices: Device[]) => {
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(newDevices));
      setDevices(newDevices);
    } catch (error) {
      console.error('Failed to save devices:', error);
    }
  };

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

  const addDevice = (device: Device) => {
    const normalized = normalizeDevice(device);
    const newDevices = [...devices.filter((d) => d.id !== normalized.id), normalized];
    saveDevices(newDevices);
    setSelectedDevice(normalized);
  };

  const removeDevice = (deviceId: string) => {
    const newDevices = devices.filter((d) => d.id !== deviceId);
    saveDevices(newDevices);
    if (selectedDevice?.id === deviceId) {
      setSelectedDevice(null);
    }
  };

  const updateDevice = (deviceId: string, updates: Partial<Device>) => {
    const newDevices = devices.map((d) =>
      d.id === deviceId ? normalizeDevice({ ...d, ...updates }) : d,
    );
    saveDevices(newDevices);
    if (selectedDevice?.id === deviceId) {
      const updated = newDevices.find((d) => d.id === deviceId) ?? null;
      setSelectedDevice(updated);
    }
  };

  return { devices, selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice };
}
