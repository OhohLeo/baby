import { ViewStyle } from 'react-native';

/** Cross-platform shadow via CSS box-shadow syntax (RN New Architecture + web). */
export function createShadow(boxShadow: string): ViewStyle {
  return { boxShadow };
}
