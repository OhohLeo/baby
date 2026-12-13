import { act } from '@testing-library/react-native';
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

/**
 * `translate` returns the key itself, so assertions read as the i18n key.
 *
 * `interpolate: true` folds the values in as `key|a|b` instead. Suites that
 * render several elements from the SAME key — the photo tiles, which differ
 * only by id and state — need that, or `getByLabelText` cannot tell them apart.
 * Tile labels are also the only selector this project has, since it uses no
 * testIDs, so they are worth asserting on precisely.
 */
export const localeContextMock = ({ interpolate = false } = {}) => ({
  useLocale: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      interpolate && values !== undefined ? `${key}|${Object.values(values).join('|')}` : key,
    locale: 'en',
    setLocale: jest.fn(),
  }),
});

/**
 * The `react-native-paper` components a suite actually renders, backed by their
 * plain RN equivalents.
 *
 * Paper cannot be imported under `testEnvironment: 'node'` — it reaches
 * `Animated.createAnimatedComponent`, which the hand-written `react-native`
 * mock does not provide — so every component suite stubs it. Naming the parts
 * keeps each suite honest about what it renders while the shapes stay in one
 * place.
 */
export const paperMock = () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rn = require('react-native');
  return {
    Text: rn.Text,
    Icon: () => null,
    ActivityIndicator: rn.ActivityIndicator,
    Button: rn.Pressable,
    FAB: rn.Pressable,
  };
};

/**
 * An in-memory `zustandStorage`, plus the map behind it so a test can inspect
 * or seed what was persisted.
 *
 * `jest.setup.ts` installs one of these globally; a store suite that wants to
 * assert on persistence installs its own over it.
 */
export const mmkvMemoryMock = () => {
  const memory = new Map<string, string>();
  return {
    memory,
    zustandStorage: {
      getItem: (name: string) => memory.get(name) ?? null,
      setItem: (name: string, value: string) => {
        memory.set(name, value);
      },
      removeItem: (name: string) => {
        memory.delete(name);
      },
    },
  };
};

export const themeTokensMock = () => ({
  useThemeTokens: () => ({
    bg: '#fff',
    onSurface: '#000',
    onSurfaceVar: '#666',
    outline: '#ccc',
    primary: '#00f',
    error: '#f00',
    success: '#0a0',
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
