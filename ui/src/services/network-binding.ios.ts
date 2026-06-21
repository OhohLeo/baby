import { Platform } from 'react-native';

export async function bindToNetwork(ssid: string, password?: string): Promise<void> {
  if (Platform.OS !== 'ios') {
    return;
  }

  console.warn('iOS network binding requires native module - not yet implemented');
}

export async function unbindFromNetwork(): Promise<void> {
  if (Platform.OS !== 'ios') {
    return;
  }

  console.warn('iOS network unbinding requires native module - not yet implemented');
}
