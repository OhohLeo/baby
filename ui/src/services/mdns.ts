import { Platform } from 'react-native';
import Zeroconf, { ZeroconfService } from 'react-native-zeroconf';

export interface MdnsDevice {
  name: string;
  host: string;
  port: number;
  addresses: string[];
}

let zeroconf: Zeroconf | null = null;
let currentCallback: ((device: MdnsDevice) => void) | null = null;
let listenerAttached = false;

export function isMdnsSupported(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

function getZeroconf(): Zeroconf | null {
  if (!isMdnsSupported()) {
    return null;
  }
  if (!zeroconf) {
    zeroconf = new Zeroconf();
  }
  return zeroconf;
}

export function startDiscovery(onDeviceFound: (device: MdnsDevice) => void): void {
  const instance = getZeroconf();
  if (!instance) {
    return;
  }

  currentCallback = onDeviceFound;

  // Attach the 'resolved' listener exactly once — calling startDiscovery repeatedly
  // must not stack duplicate listeners on the shared Zeroconf instance.
  if (!listenerAttached) {
    instance.on('resolved', (service: ZeroconfService) => {
      if (service.name.startsWith('baby')) {
        currentCallback?.({
          name: service.name,
          host: service.host,
          port: service.port,
          addresses: service.addresses,
        });
      }
    });
    listenerAttached = true;
  }

  instance.scan('_http._tcp', 'local');
}

export function stopDiscovery(): void {
  currentCallback = null;
  if (!zeroconf) {
    return;
  }
  zeroconf.stop();
}
