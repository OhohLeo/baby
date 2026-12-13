import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import BatteryStatusRow from '@/components/battery-status';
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
jest.mock('react-native-paper', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').paperMock(),
);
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
  ['en', 'Battery ≈ 72% · 3.92 V · Charging'],
  ['fr', 'Batterie ≈ 72 % · 3,92 V · En charge'],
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
  expect(screen.getByLabelText('Last reading · Battery ≈ 72% · 3.92 V · Charging')).toBeTruthy();
});

it('marks offline readings old and disables refresh', () => {
  useBatteryStore.getState().acceptSnapshot('device-1', value);
  render(<BatteryStatusRow device={makeDevice({ btState: 'disconnected' })} />);
  expect(screen.getByLabelText('Last reading · Battery ≈ 72% · 3.92 V · Charging')).toBeTruthy();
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
  expect(screen.getByLabelText('Battery ≈ 72% · 3.92 V · Charging')).toBeTruthy();
  expect(screen.getByLabelText('Refresh battery reading').props.disabled).toBe(true);
  act(stop);
});
