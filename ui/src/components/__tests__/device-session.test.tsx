import React from 'react';
import { render } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import AppShell from '@/components/AppShell';
import type { Device } from '@/types/device';

/**
 * Which devices get an event subscription at all.
 *
 * `device.transport` records how a device was ADDED, not how it is connected
 * now — so filtering the session on it left every mDNS-discovered or
 * hand-entered device with no subscription of any kind: no photo
 * announcements, no transport changes, nothing. The session decides internally
 * which transport it can use; the shell must not decide it a second time on a
 * different question.
 */
const mounted: string[] = [];
jest.mock('@/components/DeviceSession', () => ({
  __esModule: true,
  default: ({ device }: { device: Device }) => {
    mounted.push(device.id);
    return null;
  },
}));

jest.mock('@/hooks/use-photo-sync', () => ({
  __esModule: true,
  usePhotoSyncEngine: jest.fn(),
}));

let mockDevices: Device[] = [];
jest.mock('@/hooks/use-devices', () => ({
  useDevices: () => ({
    devices: mockDevices,
    selectedDevice: mockDevices[0] ?? null,
    setSelectedDevice: jest.fn(),
    addDevice: jest.fn(),
    removeDevice: jest.fn(),
    updateDevice: jest.fn(),
  }),
}));

jest.mock(
  '@/hooks/use-theme-tokens',
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  () => require('@/__tests__/test-support').themeTokensMock(),
);
jest.mock('@/components/NavRail', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/DevicesSheet', () => ({ __esModule: true, default: () => null }));
jest.mock('@/contexts/LogStreamingContext', () => ({
  LogStreamingProvider: ({ children }: { children: React.ReactNode }) => children,
}));

beforeEach(() => {
  mounted.length = 0;
});

it('subscribes a device added over Wi-Fi, not only Bluetooth ones', () => {
  mockDevices = [
    makeDevice({ id: 'ble-1', transport: 'bluetooth' }),
    makeDevice({ id: 'wifi-1', transport: 'wifi', ip: '192.168.1.9' }),
  ];

  render(
    <AppShell>
      <></>
    </AppShell>,
  );

  expect(mounted.sort()).toEqual(['ble-1', 'wifi-1']);
});
