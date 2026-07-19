import { Platform, PermissionsAndroid } from 'react-native';

export type BlePermissionResult =
  { granted: true } | { granted: false; reason: 'denied' | 'blocked' };

function isModernApi(): boolean {
  return Number(Platform.Version) >= 31;
}

export function isBlePermissionSupported(): boolean {
  return Platform.OS === 'android';
}

export async function requestBlePermissions(): Promise<BlePermissionResult> {
  if (Platform.OS !== 'android') {
    return { granted: true };
  }

  try {
    const permissions = isModernApi()
      ? [
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        ]
      : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];

    const results = await PermissionsAndroid.requestMultiple(permissions);

    const allGranted = Object.values(results).every(
      (status) => status === PermissionsAndroid.RESULTS.GRANTED,
    );
    if (allGranted) {
      return { granted: true };
    }

    const anyBlocked = Object.values(results).some(
      (status) => status === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN,
    );
    return { granted: false, reason: anyBlocked ? 'blocked' : 'denied' };
  } catch (error) {
    console.error('BLE permission request failed:', error);
    return { granted: false, reason: 'denied' };
  }
}
