import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import PhotoViewer from '@/components/PhotoViewer';
import * as photoBytes from '@/services/photo-bytes';

jest.mock('@/contexts/LocaleContext', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').localeContextMock(),
);
jest.mock('react-native-paper', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rn = require('react-native');
  return { Text: rn.Text, Icon: () => null };
});
jest.mock('@/utils/photo-cache', () => ({
  __esModule: true,
  getCachedThumb: () => null,
  listCachedThumbs: () => [],
}));
jest.mock('@/utils/photo-archive', () => ({
  __esModule: true,
  getArchivedPhoto: () => null,
  listArchivedPhotos: () => [],
}));

const mockRequestPriority = jest.fn();
jest.mock('@/services/photo-sync', () => ({
  __esModule: true,
  requestPriority: (...args: unknown[]) => mockRequestPriority(...args),
}));

const DEV = 'dev-1';

function show(canFetch = true) {
  const onClose = jest.fn();
  render(
    <PhotoViewer
      deviceId={DEV}
      photoId={7}
      dayLabel="Today"
      timeLabel="14:30"
      canFetch={canFetch}
      onClose={onClose}
    />,
  );
  return { onClose };
}

beforeEach(() => {
  mockRequestPriority.mockClear();
  photoBytes.clearDevice(DEV);
});

describe('what the footer says', () => {
  it('reports a stored photo as being on the phone', () => {
    photoBytes.publish(DEV, 7, { level: 'full', uri: 'file:///full/7.jpg' });
    show();
    expect(screen.getByText('library.viewerOnPhone')).toBeTruthy();
  });

  it('reports a preview as preview-only, with the full photo queued', () => {
    photoBytes.publish(DEV, 7, { level: 'thumb', uri: 'file:///7.jpg' });
    show();
    expect(screen.getByText('library.viewerQueued')).toBeTruthy();
  });

  it('reports an index-only photo as not downloaded', () => {
    show();
    expect(screen.getByText('library.viewerNotDownloaded')).toBeTruthy();
  });

  it('never shows a byte count', () => {
    photoBytes.publish(DEV, 7, { level: 'full', uri: 'file:///full/7.jpg' });
    show();
    expect(screen.queryByText(/\d+(\.\d+)?\s?(KB|MB)/i)).toBeNull();
  });
});

describe('a photo whose pixels are absent', () => {
  it('explains why rather than showing an error', () => {
    show();
    expect(screen.getByText('library.onlyLocationKnown')).toBeTruthy();
  });

  it('jumps the queue so the explanation is short-lived', () => {
    show();
    expect(mockRequestPriority).toHaveBeenCalledWith(7);
  });

  it('promises nothing in Bluetooth mode, where no request can be made', () => {
    show(false);
    expect(mockRequestPriority).not.toHaveBeenCalled();
  });

  it('still jumps the queue for a preview, to fetch the full photo', () => {
    photoBytes.publish(DEV, 7, { level: 'thumb', uri: 'file:///7.jpg' });
    show();
    expect(mockRequestPriority).toHaveBeenCalledWith(7);
  });

  it('asks for nothing once the full photo is held', () => {
    photoBytes.publish(DEV, 7, { level: 'full', uri: 'file:///full/7.jpg' });
    show();
    expect(mockRequestPriority).not.toHaveBeenCalled();
  });
});

describe('chrome', () => {
  it('shows the day and the photo identity', () => {
    show();
    expect(screen.getByText('Today')).toBeTruthy();
    expect(screen.getByText('14:30 · #7')).toBeTruthy();
  });

  it('closes', () => {
    const { onClose } = show();
    fireEvent.press(screen.getByLabelText('library.viewerClose'));
    expect(onClose).toHaveBeenCalled();
  });

  it('labels exactly one element with the photo, so queries stay unambiguous', () => {
    photoBytes.publish(DEV, 7, { level: 'full', uri: 'file:///full/7.jpg' });
    show();
    expect(screen.getAllByLabelText('#7')).toHaveLength(1);
  });
});
