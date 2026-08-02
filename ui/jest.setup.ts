const platformMock = {
  OS: 'android',
  Version: 33,
  select: <T>(obj: { android?: T; ios?: T; web?: T; default?: T }): T | undefined =>
    obj.android ?? obj.default,
};

jest.mock('react-native', () => ({
  Platform: platformMock,
  PermissionsAndroid: {
    PERMISSIONS: {
      BLUETOOTH_SCAN: 'android.permission.BLUETOOTH_SCAN',
      BLUETOOTH_CONNECT: 'android.permission.BLUETOOTH_CONNECT',
      ACCESS_FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION',
    },
    RESULTS: {
      GRANTED: 'granted',
      DENIED: 'denied',
      NEVER_ASK_AGAIN: 'never_ask_again',
    },
    requestMultiple: jest.fn(),
    check: jest.fn(),
    openSettings: jest.fn(),
  },
  Dimensions: {
    get: () => ({ width: 375, height: 812, scale: 1, fontScale: 1 }),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  },
  View: 'View',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T>(s: T): T => s, flatten: <T>(s: T): T => s },
  Pressable: 'Pressable',
  Text: 'Text',
  Image: 'Image',
  ActivityIndicator: 'ActivityIndicator',
  Linking: { openSettings: jest.fn(), openURL: jest.fn() },
  AppState: {
    currentState: 'active',
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: jest.fn(), push: jest.fn() }),
  Slot: 'Slot',
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: () => 'MaterialCommunityIcons',
}));

jest.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.0.0' } },
}));

export {};
