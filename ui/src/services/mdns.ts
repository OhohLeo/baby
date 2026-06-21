import Zeroconf, { ZeroconfService } from 'react-native-zeroconf';

const zeroconf = new Zeroconf();

export interface MdnsDevice {
  name: string;
  host: string;
  port: number;
  addresses: string[];
}

let currentCallback: ((device: MdnsDevice) => void) | null = null;
let listenerAttached = false;

export function startDiscovery(onDeviceFound: (device: MdnsDevice) => void): void {
  currentCallback = onDeviceFound;

  // Attach the 'resolved' listener exactly once — calling startDiscovery repeatedly
  // must not stack duplicate listeners on the shared Zeroconf instance.
  if (!listenerAttached) {
    zeroconf.on('resolved', (service: ZeroconfService) => {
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

  zeroconf.scan('_http._tcp', 'local');
}

export function stopDiscovery(): void {
  currentCallback = null;
  zeroconf.stop();
}
