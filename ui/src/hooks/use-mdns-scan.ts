import { useState, useEffect } from 'react';
import * as mdns from '@/services/mdns';
import { MdnsDevice } from '@/services/mdns';

export function useMdnsScan() {
  const [devices, setDevices] = useState<MdnsDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const supported = mdns.isMdnsSupported();

  const startScan = () => {
    setDevices([]);
    setScanning(true);

    if (!supported) {
      setScanning(false);
      return;
    }

    mdns.startDiscovery((device) => {
      setDevices((prev) => {
        const key = `${device.host}:${device.port}`;
        if (prev.some((d) => `${d.host}:${d.port}` === key)) {
          return prev;
        }
        return [...prev, device];
      });
    });

    setTimeout(() => setScanning(false), 5000);
  };

  const stopScan = () => {
    if (supported) {
      mdns.stopDiscovery();
    }
    setScanning(false);
  };

  useEffect(() => {
    return () => {
      if (supported) {
        mdns.stopDiscovery();
      }
    };
  }, [supported]);

  return { devices, scanning, supported, startScan, stopScan };
}
