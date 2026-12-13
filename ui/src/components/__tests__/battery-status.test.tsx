import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import BatteryStatusRow from '@/components/battery-status';
import BatteryBadge from '@/components/battery-badge';
import { useBatteryStore } from '@/stores/battery-store';
import { startBatterySession } from '@/services/battery-session';

let mockLocale = 'en';
jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { I18n } = require('i18n-js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { translations } = require('@/i18n/translations');
    const i18n = new I18n(translations, { locale: mockLocale });
    return { locale: mockLocale, t: (key: string) => i18n.t(key) };
  },
}));
jest.mock('@/hooks/use-theme-tokens', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').themeTokensMock(),
);
// Icons render as their glyph name, coloured, so the badge's arrows are observable.
jest.mock('react-native-paper', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createElement } = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  return {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ...require('@/__tests__/test-support').paperMock(),
    Icon: ({ source, color }: { source: string; color?: string }) =>
      createElement(Text, { style: { color } }, source),
  };
});
jest.mock('@/services/ble', () => ({
  subscribeStatusTokens: () => ({ ready: Promise.resolve(), remove: () => {} }),
  queryBatteryStatus: async () => {},
}));

const value = { supported: true, voltage_mv: 3920, level_pct: 72, charge_state: 'charging' };
beforeEach(() => {
  jest.useFakeTimers();
  useBatteryStore.setState({ byDeviceId: {} });
  useBatteryStore.getState().beginSession('device-1');
  mockLocale = 'en';
});
afterEach(() => jest.useRealTimers());

it.each([
  ['en', 'Battery ≈ 72% · 3.92 V · Likely charging'],
  ['fr', 'Batterie ≈ 72 % · 3,92 V · Charge probable'],
])('renders accessible estimates in %s', (locale, label) => {
  mockLocale = locale;
  useBatteryStore.getState().acceptSnapshot('device-1', value);
  render(<BatteryStatusRow device={makeDevice()} />);
  expect(screen.getByLabelText(label)).toBeTruthy();
});

it.each([
  ['full_estimated', true, 4200, 100, 'Battery ≈ 100% · 4.20 V · Estimated full'],
  ['unknown', true, null, null, 'Battery · Reading unavailable'],
  ['unsupported', false, null, null, 'Battery · Unsupported'],
])('preserves %s semantics', (state, supported, mv, pct, label) => {
  useBatteryStore
    .getState()
    .acceptSnapshot('device-1', { supported, voltage_mv: mv, level_pct: pct, charge_state: state });
  render(<BatteryStatusRow device={makeDevice()} />);
  expect(screen.getByLabelText(label)).toBeTruthy();
});

it('marks a sample old when the periodic updates stop', () => {
  useBatteryStore.getState().acceptSnapshot('device-1', value);
  render(<BatteryStatusRow device={makeDevice()} />);
  act(() => {
    jest.advanceTimersByTime(20_001);
  });
  expect(
    screen.getByLabelText('Last reading · Battery ≈ 72% · 3.92 V · Likely charging'),
  ).toBeTruthy();
});

it('marks offline readings old and disables refresh', () => {
  useBatteryStore.getState().acceptSnapshot('device-1', value);
  render(<BatteryStatusRow device={makeDevice({ btState: 'disconnected' })} />);
  expect(
    screen.getByLabelText('Last reading · Battery ≈ 72% · 3.92 V · Likely charging'),
  ).toBeTruthy();
  expect(screen.getByLabelText('Refresh battery reading').props.disabled).toBe(true);
});

it('never shows another device’s reading', () => {
  useBatteryStore.getState().acceptSnapshot('device-1', value);
  render(<BatteryStatusRow device={makeDevice({ id: 'other' })} />);
  expect(screen.queryByText(/72%/)).toBeNull();
  expect(screen.getByLabelText('Battery · Reading unavailable')).toBeTruthy();
});

it('keeps last data visible while manually refreshing', async () => {
  const stop = startBatterySession({ id: 'device-1', onWifi: false });
  useBatteryStore.getState().acceptSnapshot('device-1', value);
  render(<BatteryStatusRow device={makeDevice()} />);
  await act(async () => {
    fireEvent.press(screen.getByLabelText('Refresh battery reading'));
  });
  expect(screen.getByLabelText('Battery ≈ 72% · 3.92 V · Likely charging')).toBeTruthy();
  expect(screen.getByLabelText('Refresh battery reading').props.disabled).toBe(true);
  act(stop);
});

it.each([
  ['en', 'Battery ≈ 72% · 3.92 V · Likely not charging'],
  ['fr', 'Batterie ≈ 72 % · 3,92 V · Probablement hors charge'],
])('describes non-charging as an estimate in %s', (locale, label) => {
  mockLocale = locale;
  useBatteryStore.getState().acceptSnapshot('device-1', { ...value, charge_state: 'not_charging' });
  render(<BatteryStatusRow device={makeDevice()} />);
  expect(screen.getByLabelText(label)).toBeTruthy();
});

it.each([
  [
    'en',
    'Battery ≈ 72% · 3.92 V · Likely charging',
    'Battery ≈ 72% · 3.92 V · Charge state undetermined',
    'Battery · Reading unavailable',
  ],
  [
    'fr',
    'Batterie ≈ 72 % · 3,92 V · Charge probable',
    'Batterie ≈ 72 % · 3,92 V · État de charge indéterminé',
    'Batterie · Mesure indisponible',
  ],
])(
  'distinguishes charge uncertainty from unavailable data in %s',
  (locale, charging, unknown, unavailable) => {
    mockLocale = locale;
    const store = useBatteryStore.getState();
    store.acceptSnapshot('device-1', value);
    render(<BatteryStatusRow device={makeDevice()} />);
    expect(screen.getByLabelText(charging)).toBeTruthy();
    act(() => {
      store.acceptSnapshot('device-1', { ...value, charge_state: 'unknown' });
    });
    expect(screen.getByLabelText(unknown)).toBeTruthy();
    expect(screen.queryByLabelText(charging)).toBeNull();
    expect(screen.queryByText(/Last reading|Dernière mesure/)).toBeNull();
    act(() => {
      store.acceptSnapshot('device-1', {
        supported: true,
        voltage_mv: null,
        level_pct: null,
        charge_state: 'unknown',
      });
    });
    expect(screen.getByLabelText(unavailable)).toBeTruthy();
    expect(screen.queryByText(/72/)).toBeNull();
  },
);

describe('BatteryBadge', () => {
  it.each([
    ['en', 'charging', 'Battery 72%, likely charging', '72%', 'arrow-up', '#0a0'],
    ['fr', 'charging', 'Batterie 72 %, charge probable', '72 %', 'arrow-up', '#0a0'],
    ['en', 'not_charging', 'Battery 72%, likely discharging', '72%', 'arrow-down', '#f00'],
    ['fr', 'not_charging', 'Batterie 72 %, décharge probable', '72 %', 'arrow-down', '#f00'],
  ])('shows the %s %s arrow before the level', (locale, state, label, pct, arrow, color) => {
    mockLocale = locale;
    useBatteryStore.getState().acceptSnapshot('device-1', { ...value, charge_state: state });
    render(<BatteryBadge device={makeDevice()} />);
    expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getByText(pct)).toBeTruthy();
    expect(screen.getByText(arrow).props.style.color).toBe(color);
    expect(screen.getByText('battery-70')).toBeTruthy();
  });

  it.each([
    ['full_estimated', 4200, 100, 'Battery 100%, estimated full', 'battery'],
    ['unknown', 3920, 72, 'Battery 72%, charge state undetermined', 'battery-70'],
  ])('shows %s without an arrow', (state, mv, pct, label, glyph) => {
    useBatteryStore.getState().acceptSnapshot('device-1', {
      supported: true,
      voltage_mv: mv,
      level_pct: pct,
      charge_state: state,
    });
    render(<BatteryBadge device={makeDevice()} />);
    expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getByText(glyph)).toBeTruthy();
    expect(screen.queryByText(/^arrow-/)).toBeNull();
  });

  it.each([
    ['unknown', true],
    ['unsupported', false],
  ])('renders nothing for %s without a level', (state, supported) => {
    useBatteryStore.getState().acceptSnapshot('device-1', {
      supported,
      voltage_mv: null,
      level_pct: null,
      charge_state: state,
    });
    expect(render(<BatteryBadge device={makeDevice()} />).toJSON()).toBeNull();
  });

  it('renders nothing before any reading', () => {
    expect(render(<BatteryBadge device={makeDevice({ id: 'other' })} />).toJSON()).toBeNull();
  });

  it('dims and labels a reading once it becomes old', () => {
    const dimmed = (label: string) =>
      [screen.getByLabelText(label).props.style].flat().some((style) => style?.opacity === 0.5);
    useBatteryStore.getState().acceptSnapshot('device-1', value);
    render(<BatteryBadge device={makeDevice()} />);
    expect(dimmed('Battery 72%, likely charging')).toBe(false);
    act(() => {
      jest.advanceTimersByTime(20_001);
    });
    expect(dimmed('Last reading · Battery 72%, likely charging')).toBe(true);
  });
});
