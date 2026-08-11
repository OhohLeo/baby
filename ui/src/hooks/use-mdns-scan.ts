import { useState, useEffect } from 'react';
import * as mdns from '@/services/mdns';
import { MdnsDevice } from '@/services/mdns';
import { joinedSsid } from '@/services/network-binding';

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

    // mDNS cannot work while this process is bound to the device's SoftAP, and
    // pretending otherwise is worse than not scanning.
    //
    // `react-native-zeroconf` goes through `NsdManager`, which runs in
    // `system_server` — our `bindProcessToNetwork` scopes THIS process's sockets
    // and DNS, not another process's multicast, so discovery still runs over
    // whatever network the system considers default. `baby.local` would not
    // resolve for us either: the AP serves no DNS. Nothing is lost, because the
    // app addresses the device by the literal IP from `WIFI_READY:<ip>`.
    if (joinedSsid() !== null) {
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
