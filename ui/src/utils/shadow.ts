import { Platform, ViewStyle } from 'react-native';

type NativeShadow = {
  color?: string;
  offset?: { width: number; height: number };
  opacity?: number;
  radius?: number;
  elevation?: number;
};

/** Use boxShadow on web; shadow* + elevation on iOS/Android. */
export function createShadow(webBoxShadow: string, native: NativeShadow = {}): ViewStyle {
  if (Platform.OS === 'web') {
    return { boxShadow: webBoxShadow };
  }
  return {
    shadowColor: native.color ?? '#000',
    shadowOffset: native.offset ?? { width: 0, height: 2 },
    shadowOpacity: native.opacity ?? 0.1,
    shadowRadius: native.radius ?? 8,
    elevation: native.elevation ?? 2,
  };
}
