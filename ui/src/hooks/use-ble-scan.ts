import { useState, useEffect } from 'react';
import { Device } from 'react-native-ble-plx';
import * as ble from '@/services/ble';

export function useBleScan() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startScan = () => {
    setDevices([]);
    setError(null);
    setScanning(true);

    ble.startScan((device) => {
      setDevices((prev) => {
        if (prev.find((d) => d.id === device.id)) {
          return prev;
        }
        return [...prev, device];
      });
    });
  };

  const stopScan = () => {
    ble.stopScan();
    setScanning(false);
  };

  useEffect(() => {
    return () => {
      ble.stopScan();
    };
  }, []);

  return { devices, scanning, error, startScan, stopScan };
}
