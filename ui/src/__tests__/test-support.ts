import { act, screen } from '@testing-library/react-native';
import { AppState } from 'react-native';
import type { Device } from '@/types/device';

/**
 * Mock factories and event pumps shared across test files.
 *
 * They live here because `yarn dup` (jscpd) is a hard gate at 1%: the locale and
 * theme stubs, and the AppState pump, are byte-identical in every component and
 * hook test, and copy-pasting them once more pushed the repo over the threshold.
 *
 * Use them from inside a `jest.mock` factory with `require`:
 *
 *   jest.mock('@/contexts/LocaleContext', () =>
 *     require('@/__tests__/test-support').localeContextMock());
 *
 * A factory may not close over module-scope variables (babel-plugin-jest-hoist
 * hoists it above every declaration), but `require` is on its allow-list.
 */

/**
 * Baseline BLE-added device every suite starts from. One shared factory (not
 * one per file) because the literal is ~70 tokens and jscpd flags any two
 * copies. Suites override the fields their scenario cares about.
 */
export function makeDevice(overrides: Partial<Device> = {}): Device {
  return {
    id: 'device-1',
    name: 'baby',
    short: 'baby',
    type: 'Generic ESP32',
    icon: 'memory',
    transport: 'bluetooth',
    connected: true,
    btState: 'connected',
    wifiState: 'disconnected',
    paired: true,
    ...overrides,
  };
}

/** `translate` returns the key itself, so assertions read as the i18n key. */
export const localeContextMock = () => ({
  useLocale: () => ({
    t: (key: string) => key,
    locale: 'en',
    setLocale: jest.fn(),
  }),
});

export const themeTokensMock = () => ({
  useThemeTokens: () => ({
    bg: '#fff',
    onSurface: '#000',
    onSurfaceVar: '#666',
    outline: '#ccc',
    primary: '#00f',
    error: '#f00',
    surface: '#eee',
  }),
});

type AppStateMock = { currentState: string; addEventListener: jest.Mock };

/** The `AppState` stub installed by `jest.setup.ts`. */
export const appStateMock = AppState as unknown as AppStateMock;

/**
 * Drive a foreground/background transition through the most recently registered
 * 'change' handler — the one belonging to the hook under test.
 */
export function emitAppState(next: string): void {
  const changeCalls = appStateMock.addEventListener.mock.calls.filter((c) => c[0] === 'change');
  const handler = changeCalls[changeCalls.length - 1]?.[1] as ((s: string) => void) | undefined;
  if (!handler) {
    throw new Error('no AppState change listener registered');
  }
  act(() => {
    handler(next);
  });
}

/**
 * Shared across the `ConnectionModal` and `PhotosScreen` tests — both mount the manual
 * SoftAP fallback and both need to assert a retry tap reaches
 * `requestSoftApRejoin`. A module-scope `jest.fn()`, not one created inside the
 * mock factory: babel-plugin-jest-hoist hoists the factory above every
 * declaration, so a variable it can close over has to live in a `require`-able
 * module instead (see the file header).
 */
export const requestSoftApRejoinMock = jest.fn();

export const useSoftApJoinMock = () => ({
  __esModule: true,
  requestSoftApRejoin: (...args: unknown[]) => requestSoftApRejoinMock(...args),
});

/**
 * Asserts the manual SoftAP fallback (`SoftApManualFallback`) rendered: the
 * decline/instructions copy, the literal credentials, and the retry control.
 * Shared so the `ConnectionModal` and `PhotosScreen` tests do not re-list the same six
 * assertions for the same shared component.
 */
export function expectSoftApManualFallback(): void {
  expect(screen.getByText('wifi.joinDeclinedHint')).toBeTruthy();
  expect(screen.getByText('wifi.hotspotInstructions')).toBeTruthy();
  expect(screen.getByText('wifi.hotspotReachabilityHint')).toBeTruthy();
  // Credentials must stay literal — this is what the user types into OS settings.
  expect(screen.getByText('baby')).toBeTruthy();
  expect(screen.getByText('babypassword')).toBeTruthy();
  expect(screen.getByLabelText('wifi.joinAutomatically')).toBeTruthy();
}
