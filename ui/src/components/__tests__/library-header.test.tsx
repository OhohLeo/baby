import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import LibraryHeader from '@/components/LibraryHeader';
import { SYNC_READOUT_LINGER_MS } from '@/constants/photos';
import type { SyncProgress } from '@/services/photo-sync';

const mockForceSync = jest.fn();
const mockSetUserPaused = jest.fn();
let mockProgress: SyncProgress;
jest.mock('@/services/photo-sync', () => ({
  __esModule: true,
  forceSync: (...a: unknown[]) => mockForceSync(...a),
  setUserPaused: (...a: unknown[]) => mockSetUserPaused(...a),
  subscribeProgress: () => () => undefined,
  getProgress: () => mockProgress,
}));

jest.mock('@/contexts/LocaleContext', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').localeContextMock({ interpolate: true }),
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

function progressOf(overrides: Partial<SyncProgress> = {}): SyncProgress {
  return {
    total: 10,
    withThumb: 4,
    withFull: 0,
    phase: 'previews',
    paused: false,
    syncing: true,
    ...overrides,
  };
}

function renderHeader(
  props: Partial<React.ComponentProps<typeof LibraryHeader>> & { progress?: SyncProgress } = {},
) {
  const { progress, ...rest } = props;
  mockProgress = progress ?? progressOf();
  render(<LibraryHeader title="Library" online canFetch {...rest} />);
}

beforeEach(() => {
  jest.useFakeTimers();
  mockForceSync.mockClear();
  mockSetUserPaused.mockClear();
  mockProgress = progressOf();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the readout', () => {
  it('counts previews while they are streaming in', () => {
    renderHeader();
    expect(screen.getByText('library.loadingPreviews|4|10')).toBeTruthy();
  });

  it('moves to full photos once every preview is present', () => {
    renderHeader({ progress: progressOf({ withThumb: 10, withFull: 3, phase: 'fulls' }) });
    expect(screen.getByText('library.storingFull|3|10')).toBeTruthy();
  });

  it('says how many photos are stored once everything is', () => {
    renderHeader({
      progress: progressOf({ withThumb: 10, withFull: 10, phase: 'idle', syncing: false }),
    });
    expect(screen.getByText('library.allStored|10')).toBeTruthy();
  });

  it('disappears five seconds after the archive is complete', () => {
    renderHeader({
      progress: progressOf({ withThumb: 10, withFull: 10, phase: 'idle', syncing: false }),
    });
    expect(screen.getByText('library.allStored|10')).toBeTruthy();

    // `act`, or the fuse fires outside React's knowledge and the assertion
    // reads a tree that was never re-rendered.
    act(() => {
      jest.advanceTimersByTime(SYNC_READOUT_LINGER_MS);
    });

    expect(screen.queryByText('library.allStored|10')).toBeNull();
    // The title never goes: it is the screen's identity, not a status.
    expect(screen.getByText('Library')).toBeTruthy();
  });

  it('stays while work is still happening', () => {
    renderHeader();
    act(() => {
      jest.advanceTimersByTime(SYNC_READOUT_LINGER_MS * 3);
    });
    expect(screen.getByText('library.loadingPreviews|4|10')).toBeTruthy();
  });

  it('is absent entirely for an empty archive', () => {
    renderHeader({ progress: progressOf({ total: 0, withThumb: 0, syncing: false }) });
    expect(screen.queryByText(/library\.(loadingPreviews|allStored)/)).toBeNull();
  });
});

describe('Bluetooth', () => {
  it('explains the mode rather than reporting a failure', () => {
    // A first-class state: the index is there, the pixels are not, and that is
    // the contract. Its copy is its own key, never the preview progress line.
    renderHeader({ canFetch: false, online: false, progress: progressOf({ withThumb: 4 }) });
    expect(screen.getByText('library.bluetoothIndexOnly|4|10')).toBeTruthy();
    expect(screen.queryByText(/loadingPreviews/)).toBeNull();
  });

  it('offers no pause control, since nothing is downloading', () => {
    renderHeader({ canFetch: false, online: false });
    expect(screen.queryByLabelText('library.pause')).toBeNull();
  });
});

describe('the link affordance', () => {
  it('forces a sync when online', () => {
    renderHeader();
    fireEvent.press(screen.getByLabelText('library.online'));
    expect(mockForceSync).toHaveBeenCalled();
  });

  it('reads offline and is still tappable, to attempt a reconnection', () => {
    renderHeader({ online: false });
    fireEvent.press(screen.getByLabelText('library.offline'));
    expect(mockForceSync).toHaveBeenCalled();
  });
});

describe('pause and resume', () => {
  it('offers pause while downloading', () => {
    renderHeader();
    fireEvent.press(screen.getByLabelText('library.pause'));
    expect(mockSetUserPaused).toHaveBeenCalledWith(true);
  });

  it('offers resume once paused', () => {
    renderHeader({ progress: progressOf({ paused: true }) });
    expect(screen.getByLabelText('library.resume')).toBeTruthy();
  });
});
