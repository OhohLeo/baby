import { createContext, useContext } from 'react';

type DevicesContextType = {
  openDevices: () => void;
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
