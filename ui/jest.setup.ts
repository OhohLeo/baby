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
      // Runtime gate for WifiNetworkSpecifier from API 33 — requested
      // contextually by `@/services/network-binding`.`ensureJoinPermission`.
      NEARBY_WIFI_DEVICES: 'android.permission.NEARBY_WIFI_DEVICES',
    },
    RESULTS: {
      GRANTED: 'granted',
      DENIED: 'denied',
      NEVER_ASK_AGAIN: 'never_ask_again',
    },
    requestMultiple: jest.fn(),
    // Single-permission request — `requestMultiple` is the BLE bring-up path.
    request: jest.fn(),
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
  // Host component: the component under test gates on `visible` itself and
  // returns null when closed, so the stub can render its children plainly.
  Modal: 'Modal',
  // Host component so `fireEvent.changeText` works — the Paper mocks in the
  // component suites render their TextInput through this.
  TextInput: 'TextInput',
  Image: 'Image',
  ActivityIndicator: 'ActivityIndicator',
  Linking: { openSettings: jest.fn(), openURL: jest.fn() },
  AppState: {
    currentState: 'active',
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

// The local Expo module (`ui/modules/local-hotspot`) reaches for the JSI host
// object at import time. Under `testEnvironment: 'node'` there is no native
// runtime, so anything importing `@/services/hotspot` would explode.
// Path is relative to THIS file (the project root), and resolves to the same
// module as the service's `../../modules/local-hotspot`.
jest.mock('./modules/local-hotspot', () => ({
  __esModule: true,
  default: {
    isSupported: jest.fn(() => true),
    activeSsid: jest.fn(() => null),
    startHotspot: jest.fn(async () => ({
      kind: 'started',
      ssid: 'AndroidShare_1234',
      passphrase: 'hunter2hunter2',
    })),
    stopHotspot: jest.fn(async () => undefined),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: jest.fn(), push: jest.fn(), replace: jest.fn() }),
  // NavRail reads usePathname() to mark the active destination; without it the
  // component throws on render in every test that mounts the rail.
  usePathname: () => '/',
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
