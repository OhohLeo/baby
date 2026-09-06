import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import * as photoBytes from '@/services/photo-bytes';
import { usePhotoIndexStore } from '@/stores/photo-index-store';
import type { Device } from '@/types/device';

import LibraryScreen from '@/screens/LibraryScreen';

/**
 * A `t` that folds its interpolation values into the returned string.
 *
 * The shared `localeContextMock` returns the key alone, which is right for the
 * suites that assert on a fixed label — but every tile here uses the SAME key
 * and differs only by its values, so without interpolation `getByLabelText`
 * could not tell two photos apart. Tile labels are also the only selector the
 * E2E suites get, since this project uses no testIDs, so they are worth
 * asserting on properly.
 */
jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => ({
    locale: 'en',
    setLocale: jest.fn(),
    t: (key: string, values?: Record<string, unknown>) =>
      values === undefined ? key : `${key}|${Object.values(values).join('|')}`,
  }),
}));

jest.mock(
  '@/hooks/use-theme-tokens',
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  () => require('@/__tests__/test-support').themeTokensMock(),
);

// Paper pulls in `Animated.createAnimatedComponent`, which the hand-written
// `react-native` mock in `jest.setup.ts` does not provide. Only three
// components are reached from here.
jest.mock('react-native-paper', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rn = require('react-native');
  return {
    Text: rn.Text,
    Button: rn.Pressable,
    Icon: () => null,
    ActivityIndicator: rn.ActivityIndicator,
    FAB: rn.Pressable,
  };
});

jest.mock('@/utils/mmkv', () => ({
  zustandStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}));

jest.mock('@/utils/photo-cache', () => ({
  __esModule: true,
  getCachedThumb: () => null,
  listCachedThumbs: () => [],
  purgeDeviceThumbs: jest.fn(),
}));

jest.mock('@/utils/photo-archive', () => ({
  __esModule: true,
  getArchivedPhoto: () => null,
  listArchivedPhotos: () => [],
  purgeDeviceArchive: jest.fn(),
}));

// The capture control brings the BLE service into this screen's graph, and
// `react-native-ble-plx` reaches its native host object at import time.
jest.mock('@/services/ble', () => ({
  __esModule: true,
  capturePhoto: jest.fn(),
  subscribePhotoEvents: () => ({ remove: jest.fn(), ready: Promise.resolve() }),
}));

const mockSetVisible = jest.fn();
const mockProgress = {
  total: 0,
  withThumb: 0,
  withFull: 0,
  phase: 'idle',
  paused: false,
  syncing: false,
};
jest.mock('@/services/photo-sync', () => ({
  __esModule: true,
  setVisible: (...args: unknown[]) => mockSetVisible(...args),
  setUserPaused: jest.fn(),
  forceSync: jest.fn(),
  subscribeProgress: () => () => undefined,
  getProgress: () => mockProgress,
  requestPriority: jest.fn(),
}));

const mockOpenDevices = jest.fn();
let mockDevice: Device | null = makeDevice({ id: 'dev-1' });
jest.mock('@/contexts/DevicesContext', () => ({
  useDevicesPanel: () => ({
    devices: mockDevice === null ? [] : [mockDevice],
    selectedDevice: mockDevice,
    openDevices: mockOpenDevices,
  }),
}));

const DEV = 'dev-1';
const NOW = Date.now();
const DAY = 86_400_000;

function seed(entries: { id: number; at: number }[]) {
  usePhotoIndexStore.setState({ byDevice: {} });
  const store = usePhotoIndexStore.getState();
  store.mergeIndex(
    DEV,
    entries.map((e) => ({ id: e.id, bytes: 1000 })),
    Math.max(...entries.map((e) => e.id)),
    NOW,
  );
  usePhotoIndexStore.setState((state) => ({
    byDevice: {
      ...state.byDevice,
      [DEV]: {
        ...state.byDevice[DEV]!,
        firstSeenTs: Object.fromEntries(entries.map((e) => [e.id, e.at])),
      },
    },
  }));
}

beforeEach(() => {
  mockDevice = makeDevice({ id: DEV });
  mockSetVisible.mockClear();
  usePhotoIndexStore.setState({ byDevice: {} });
  photoBytes.clearDevice(DEV);
  jest.restoreAllMocks();
});

function tileLabel(id: number, state: string): RegExp {
  return new RegExp(`^library\\.tileLabel\\|${id}\\|.*\\|${state}$`);
}

describe('the three tile states', () => {
  it('shows a photo whose place is known but whose pixels are not', () => {
    seed([{ id: 7, at: NOW }]);
    render(<LibraryScreen />);
    expect(screen.getByLabelText(tileLabel(7, 'library.stateIndexOnly'))).toBeTruthy();
  });

  it('shows a preview as preview-only while the full photo is queued', () => {
    seed([{ id: 7, at: NOW }]);
    photoBytes.publish(DEV, 7, { level: 'thumb', uri: 'file:///7.jpg' });
    render(<LibraryScreen />);
    expect(screen.getByLabelText(tileLabel(7, 'library.stateThumb'))).toBeTruthy();
  });

  it('shows a stored photo with no qualifier', () => {
    seed([{ id: 7, at: NOW }]);
    photoBytes.publish(DEV, 7, { level: 'full', uri: 'file:///full/7.jpg' });
    render(<LibraryScreen />);
    expect(screen.getByLabelText(tileLabel(7, 'library.stateFull'))).toBeTruthy();
  });
});

describe('a tile never regresses', () => {
  it('keeps showing a photo after the OS reclaims its bytes', () => {
    seed([{ id: 7, at: NOW }]);
    photoBytes.publish(DEV, 7, { level: 'thumb', uri: 'file:///7.jpg' });
    render(<LibraryScreen />);

    // The engine must learn the bytes are gone so it can re-fetch; the user
    // must not watch the photo turn back into a placeholder. `act` so the
    // re-render this publish triggers actually happens — without it the
    // assertion would pass on a stale tree and prove nothing.
    act(() => {
      photoBytes.publish(DEV, 7, { level: 'index' });
    });

    expect(screen.getByLabelText(tileLabel(7, 'library.stateThumb'))).toBeTruthy();
  });

  it('does not fall back to a preview once the full photo is held', () => {
    seed([{ id: 7, at: NOW }]);
    photoBytes.publish(DEV, 7, { level: 'full', uri: 'file:///full/7.jpg' });
    render(<LibraryScreen />);

    act(() => {
      photoBytes.publish(DEV, 7, { level: 'thumb', uri: 'file:///7.jpg' });
    });

    expect(screen.getByLabelText(tileLabel(7, 'library.stateFull'))).toBeTruthy();
  });
});

describe('the timeline', () => {
  it('groups photos by day, newest day first', () => {
    seed([
      { id: 1, at: NOW - 2 * DAY },
      { id: 2, at: NOW - DAY },
      { id: 3, at: NOW },
    ]);
    render(<LibraryScreen />);

    expect(screen.getByText('library.today')).toBeTruthy();
    expect(screen.getByText('library.yesterday')).toBeTruthy();
    expect(screen.getAllByLabelText(/library\.tileLabel/)).toHaveLength(3);
  });

  it('leaves hidden photos out entirely', () => {
    seed([
      { id: 1, at: NOW },
      { id: 2, at: NOW },
    ]);
    usePhotoIndexStore.getState().hideLocally(DEV, [1]);
    render(<LibraryScreen />);

    expect(screen.getAllByLabelText(/library\.tileLabel/)).toHaveLength(1);
  });

  it('reports what is on screen to the engine, without a state update', () => {
    seed([
      { id: 1, at: NOW },
      { id: 2, at: NOW },
    ]);
    render(<LibraryScreen />);

    // Nothing scrolls under `testEnvironment: 'node'`, so drive the callback
    // the list would have called. What matters is that the row's ids reach the
    // engine as a plain call — scrolling must cost zero renders.
    const list = screen.UNSAFE_getByType('FlatList' as never);
    const pairs = list.props.viewabilityConfigCallbackPairs as {
      onViewableItemsChanged: (info: { viewableItems: unknown[] }) => void;
    }[];
    pairs[0]!.onViewableItemsChanged({
      viewableItems: [{ item: { kind: 'row', dayKey: 'd', ids: [2, 1] } }],
    });

    expect(mockSetVisible).toHaveBeenCalledWith([2, 1]);
  });

  it('hands the list an exact getItemLayout, so the scrubber can seek', () => {
    seed([
      { id: 1, at: NOW },
      { id: 2, at: NOW - DAY },
    ]);
    render(<LibraryScreen />);

    const list = screen.UNSAFE_getByType('FlatList' as never);
    const getItemLayout = list.props.getItemLayout as (
      d: unknown,
      i: number,
    ) => { length: number; offset: number };
    const items = list.props.data as { kind: string }[];

    // Offsets must chain exactly: item i ends where item i+1 begins, or the
    // scrubber lands somewhere other than where it points.
    for (let i = 1; i < items.length; i += 1) {
      const previous = getItemLayout(null, i - 1);
      expect(getItemLayout(null, i).offset).toBe(previous.offset + previous.length);
    }
    expect(list.props.stickyHeaderIndices).toEqual([0, 2]);
  });
});

describe('empty and unconfigured states', () => {
  it('offers the devices sheet when no device is selected', () => {
    mockDevice = null;
    render(<LibraryScreen />);
    expect(screen.getByText('settings.noDeviceSelected')).toBeTruthy();
  });

  it('says the archive is empty rather than showing a spinner', () => {
    render(<LibraryScreen />);
    expect(screen.getByText('library.empty')).toBeTruthy();
  });
});

describe('Bluetooth mode', () => {
  it('renders the whole timeline, with placeholders where pixels are missing', () => {
    // A first-class state, not an error: the shape of the archive is persisted,
    // so it is identical to what Wi-Fi shows. Only the pixels differ.
    mockDevice = makeDevice({ id: DEV, connectionMode: 'bluetooth', wifiState: 'disconnected' });
    seed([
      { id: 1, at: NOW },
      { id: 2, at: NOW },
    ]);
    photoBytes.publish(DEV, 2, { level: 'thumb', uri: 'file:///2.jpg' });
    render(<LibraryScreen />);

    expect(screen.getByLabelText(tileLabel(2, 'library.stateThumb'))).toBeTruthy();
    expect(screen.getByLabelText(tileLabel(1, 'library.stateIndexOnly'))).toBeTruthy();
  });
});

describe('taking a photo from the library', () => {
  it('offers the control, and it works over Wi-Fi', () => {
    mockDevice = makeDevice({
      id: DEV,
      connectionMode: 'wifi_network',
      ip: '192.168.1.9',
      wifiState: 'connected',
    });
    render(<LibraryScreen />);
    expect(screen.getByLabelText('photos.capture')).toBeTruthy();
  });

  it('puts the new photo at the top immediately, dated now', () => {
    // Not "at the next refresh": a timeline built on discovery dates only ever
    // gets real days from photos the app watched being taken.
    const before = Date.now();
    usePhotoIndexStore.getState().notePhotoCaptured(DEV, 42, before);

    const index = usePhotoIndexStore.getState().byDevice[DEV]!;
    expect(index.photos[0]?.id).toBe(42);
    expect(index.firstSeenTs[42]).toBe(before);
  });

  it('is disabled rather than hidden when the link cannot carry a capture', () => {
    mockDevice = makeDevice({
      id: DEV,
      connectionMode: 'wifi_network',
      ip: '192.168.1.9',
      wifiState: 'disconnected',
      btState: 'disconnected',
    });
    render(<LibraryScreen />);
    // Hiding it would move the layout every time the transport changed.
    expect(screen.getByLabelText('photos.capture').props.disabled).toBe(true);
  });
});
