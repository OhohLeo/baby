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
  // Virtualised lists are real components in RN, not host views, so a host
  // string would never invoke `renderItem` and every list-based screen would
  // render an empty tree under test. This stub renders the whole `data` array
  // eagerly — windowing is RN's business, not an assertion's — and still
  // forwards every prop onto a host element, so a test can reach in and
  // exercise `getItemLayout` or read `stickyHeaderIndices` directly.
  FlatList: (props: {
    data?: readonly unknown[];
    renderItem?: (info: { item: unknown; index: number }) => unknown;
    keyExtractor?: (item: unknown, index: number) => string;
    ListHeaderComponent?: unknown;
    ListEmptyComponent?: unknown;
  }) => {
    const react = jest.requireActual('react');
    const { data, renderItem, keyExtractor, ListHeaderComponent, ListEmptyComponent } = props;
    const items = data ?? [];
    const wrap = (key: string, child: unknown) =>
      react.createElement(react.Fragment, { key }, child);
    const body =
      items.length === 0
        ? [wrap('empty', ListEmptyComponent ?? null)]
        : items.map((item, index) =>
            wrap(
              keyExtractor ? keyExtractor(item, index) : String(index),
              renderItem ? renderItem({ item, index }) : null,
            ),
          );
    return react.createElement('FlatList', props, [
      wrap('header', ListHeaderComponent ?? null),
      ...body,
    ]);
  },
  // `PanResponder.create` returns handlers RN spreads onto a view. Handing the
  // config straight back through `panHandlers` lets a test drive a synthetic
  // drag by calling `onPanResponderMove` itself: `testEnvironment: 'node'` has
  // no touch system to produce one.
  PanResponder: {
    create: (config: Record<string, unknown>) => ({ panHandlers: { panConfig: config } }),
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
  // Reveal animation for the two-layer photo preview. `timing().start()`
  // completes synchronously so tests observe the settled opacity without
  // fake timers; `Value` records the last value so a test can assert the
  // reduce-motion path jumped straight to 1.
  Animated: {
    View: 'Animated.View',
    Value: class AnimatedValueMock {
      value: number;
      constructor(value: number) {
        this.value = value;
      }
      setValue(next: number) {
        this.value = next;
      }
      // Enough of the driver's surface for a style prop: the test renderer only
      // records whatever this returns, so the shape matters, not the maths.
      interpolate(config: unknown) {
        return { interpolated: config, value: this.value };
      }
      addListener() {
        return '0';
      }
      removeListener() {}
    },
    timing: (value: { setValue(n: number): void }, config: { toValue: number }) => ({
      start: (cb?: (r: { finished: boolean }) => void) => {
        value.setValue(config.toValue);
        cb?.({ finished: true });
      },
      stop: () => {},
    }),
  },
  Easing: { out: (fn: unknown) => fn, quad: (t: number) => t },
  AccessibilityInfo: {
    isReduceMotionEnabled: jest.fn(async () => false),
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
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

// Same JSI-at-import-time rationale as local-hotspot above, for
// `@/services/wifi-lock` → `ui/modules/wifi-lock`.
jest.mock('./modules/wifi-lock', () => ({
  __esModule: true,
  default: {
    acquire: jest.fn(() => true),
    release: jest.fn(),
    isHeld: jest.fn(() => false),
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

// `expo-file-system` reaches expo-modules-core at import time, which needs
// `__DEV__` and a native runtime. Only `photo-cache.ts` touches it, and its own
// suite installs a richer in-memory fake over this one.
jest.mock('expo-file-system', () => ({
  File: class FileStub {
    exists = false;
    size = 0;
    uri = '';
    name = '';
    lastModified: number | null = null;
    create() {}
    delete() {}
    moveSync() {}
    writableStream() {
      return null;
    }
  },
  Directory: class DirectoryStub {
    exists = true;
    create() {}
    list(): unknown[] {
      return [];
    }
  },
  Paths: { cache: {} },
}));

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

// `react-native-mmkv` reaches its Nitro host object at import time, so any
// suite whose graph touches a persisted store would explode under
// `testEnvironment: 'node'`.
//
// Mocked at the PACKAGE boundary, not at `@/utils/mmkv`: stubbing our own
// wrapper would leave it dead code under test — including its JSON round trip,
// which is exactly where the "numeric keys become strings" hazard that
// `types/photo.ts` documents would show up — and would not even fix the crash
// for a store that imports `react-native-mmkv` directly. This way the real
// wrapper runs, and per-suite fakes still layer over it.
jest.mock('react-native-mmkv', () => {
  const memory = new Map<string, string>();
  return {
    createMMKV: () => ({
      set: (key: string, value: string) => {
        memory.set(key, value);
      },
      getString: (key: string) => memory.get(key),
      remove: (key: string) => {
        memory.delete(key);
      },
    }),
  };
});
