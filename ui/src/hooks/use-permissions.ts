import { useState, useEffect } from 'react';
import { Platform, PermissionsAndroid } from 'react-native';

export type PermissionStatus = 'granted' | 'denied' | 'undetermined';

export function usePermissions() {
  const [blePermission, setBlePermission] = useState<PermissionStatus>('undetermined');
  const [locationPermission, setLocationPermission] = useState<PermissionStatus>('undetermined');

  useEffect(() => {
    const checkPermissions = async () => {
      if (Platform.OS === 'android') {
        try {
          const bleGranted = await PermissionsAndroid.check(
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          );
          setBlePermission(bleGranted ? 'granted' : 'undetermined');

          const locationGranted = await PermissionsAndroid.check(
            PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          );
          setLocationPermission(locationGranted ? 'granted' : 'undetermined');
        } catch (error) {
          console.error('Failed to check permissions:', error);
        }
      } else {
        setBlePermission('granted');
        setLocationPermission('granted');
      }
    };
    checkPermissions();
  }, []);

  const requestPermissions = async () => {
    if (Platform.OS === 'android') {
      try {
        const permissions = [
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        ];

        const results = await PermissionsAndroid.requestMultiple(permissions);

        const bleGranted =
          results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] ===
            PermissionsAndroid.RESULTS.GRANTED &&
          results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] ===
            PermissionsAndroid.RESULTS.GRANTED;
        setBlePermission(bleGranted ? 'granted' : 'denied');

        const locationGranted =
          results[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] ===
          PermissionsAndroid.RESULTS.GRANTED;
        setLocationPermission(locationGranted ? 'granted' : 'denied');

        return bleGranted && locationGranted;
      } catch (error) {
        console.error('Failed to request permissions:', error);
        return false;
      }
    }
    return true;
  };

  return {
    blePermission,
    locationPermission,
    hasPermissions: blePermission === 'granted' && locationPermission === 'granted',
    requestPermissions,
  };
}
