import { useState, useEffect } from 'react';
import { Platform } from 'react-native';
import { Device } from 'react-native-ble-plx';
import * as ble from '@/services/ble';

export function useBleScan() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = ble.isBleSupported();

  const startScan = () => {
    setDevices([]);
    setScanning(true);
    setError(null);

    if (!supported) {
      setScanning(false);
      setError(
        Platform.OS === 'web'
          ? 'Bluetooth is not enabled in this browser. On Chrome/Edge, enable chrome://flags/#experimental-web-platform-features (and pair a Bluetooth adapter).'
          : 'Bluetooth scanning requires the iOS or Android app.',
      );
      return;
    }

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
    if (supported) {
      ble.stopScan();
    }
    setScanning(false);
  };

  useEffect(() => {
    return () => {
      if (supported) {
        ble.stopScan();
      }
    };
  }, [supported]);

  return { devices, scanning, error, supported, startScan, stopScan };
}
