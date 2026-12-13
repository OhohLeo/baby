import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import type { Device } from '@/types/device';
import { formatDateTime } from '@/utils/datetime';

import ConnectionDetails from '@/components/ConnectionDetails';

// require(), not import: babel-plugin-jest-hoist moves jest.mock() above every
// import, so a factory may only reference `mock*` bindings or call require().
jest.mock('@/contexts/LocaleContext', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').localeContextMock(),
);
jest.mock(
  '@/hooks/use-theme-tokens',
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  () => require('@/__tests__/test-support').themeTokensMock(),
);
jest.mock('react-native-paper', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').paperMock(),
);

const UTC = 1765625400;

const BLE = makeDevice({ connectionMode: 'bluetooth' });
const WIFI = makeDevice({
  transport: 'wifi',
  connectionMode: 'wifi_network',
  ip: '192.168.1.5',
  btState: 'disconnected',
});

function renderWith(device: Device) {
  return render(<ConnectionDetails device={device} />);
}

describe('ConnectionDetails — device clock row', () => {
  it.each([
    ['Bluetooth', BLE],
    ['Wi-Fi', WIFI],
  ])('shows the reported time in %s mode', (_mode, base) => {
    renderWith({ ...base, clock: { set: true, utc: UTC, utc_offset: 60 } });
    expect(screen.getByText('device.clock')).toBeTruthy();
    expect(screen.getByText(formatDateTime(UTC * 1000, 'en'))).toBeTruthy();
  });

  it.each([
    ['Bluetooth', BLE],
    ['Wi-Fi', WIFI],
  ])('says "not set" when the device does not know the time (%s)', (_mode, base) => {
    renderWith({ ...base, clock: { set: false } });
    expect(screen.getByText('device.clock')).toBeTruthy();
    expect(screen.getByText('device.clockUnset')).toBeTruthy();
  });

  it.each([
    ['Bluetooth', BLE],
    ['Wi-Fi', WIFI],
  ])('omits the row until the device answers, never a placeholder (%s)', (_mode, base) => {
    renderWith(base);
    expect(screen.queryByText('device.clock')).toBeNull();
    expect(screen.queryByText('device.clockUnset')).toBeNull();
  });
});
