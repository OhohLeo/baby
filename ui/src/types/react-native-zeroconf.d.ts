declare module 'react-native-zeroconf' {
  export interface ZeroconfService {
    name: string;
    host: string;
    port: number;
    addresses: string[];
  }

  export default class Zeroconf {
    on(event: string, callback: (service: ZeroconfService) => void): void;
    scan(type: string, protocol: string): void;
    stop(): void;
  }
}
