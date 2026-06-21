import Zeroconf, { ZeroconfService } from 'react-native-zeroconf';

const zeroconf = new Zeroconf();

export interface MdnsDevice {
  name: string;
  host: string;
  port: number;
  addresses: string[];
}

export function startDiscovery(onDeviceFound: (device: MdnsDevice) => void): void {
  zeroconf.on('resolved', (service: ZeroconfService) => {
    if (service.name.startsWith('baby')) {
      onDeviceFound({
        name: service.name,
        host: service.host,
        port: service.port,
        addresses: service.addresses,
      });
    }
  });

  zeroconf.scan('_http._tcp', 'local');
}

export function stopDiscovery(): void {
  zeroconf.stop();
}
