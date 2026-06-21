import { useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Device } from '@/types/device';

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
          setDevices(JSON.parse(stored));
        }
      } catch (error) {
        console.error('Failed to load devices:', error);
      }
    };
    loadDevices();
  }, []);

  const addDevice = (device: Device) => {
    const newDevices = [...devices, device];
    saveDevices(newDevices);
    setSelectedDevice(device);
  };

  const removeDevice = (deviceId: string) => {
    const newDevices = devices.filter((d) => d.id !== deviceId);
    saveDevices(newDevices);
    if (selectedDevice?.id === deviceId) {
      setSelectedDevice(null);
    }
  };

  const updateDevice = (deviceId: string, updates: Partial<Device>) => {
    const newDevices = devices.map((d) => (d.id === deviceId ? { ...d, ...updates } : d));
    saveDevices(newDevices);
    if (selectedDevice?.id === deviceId) {
      setSelectedDevice({ ...selectedDevice, ...updates });
    }
  };

  return { devices, selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice };
}
