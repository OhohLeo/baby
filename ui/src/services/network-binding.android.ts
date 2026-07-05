import { Platform } from 'react-native';
import WifiManager from 'react-native-wifi-reborn';

export async function bindToNetwork(ssid: string, password?: string): Promise<void> {
  if (Platform.OS !== 'android') {
    return;
  }

  try {
    await WifiManager.connectToProtectedSSID(ssid, password ?? '', false, false);
    console.log(`Connected to ${ssid}`);
  } catch (error) {
    console.error('Failed to bind to network:', error);
    throw error;
  }
}

export async function unbindFromNetwork(): Promise<void> {
  if (Platform.OS !== 'android') {
    return;
  }

  try {
    await WifiManager.disconnect();
    console.log('Disconnected from network');
  } catch (error) {
    console.error('Failed to unbind from network:', error);
  }
}
