import { createContext, useContext } from 'react';
import { Device, DevicePatch } from '@/types/device';

type DevicesContextType = {
  openDevices: () => void;
  devices: Device[];
  selectedDevice: Device | null;
  setSelectedDevice: (device: Device | null) => void;
  addDevice: (device: Device) => void;
  removeDevice: (deviceId: string) => void;
  updateDevice: (deviceId: string, updates: DevicePatch) => void;
};

const DevicesContext = createContext<DevicesContextType | null>(null);

export const DevicesProvider = DevicesContext.Provider;

export function useDevicesPanel(): DevicesContextType {
  const ctx = useContext(DevicesContext);
  if (!ctx) {
    throw new Error('useDevicesPanel must be used within DevicesProvider');
  }
  return ctx;
}
