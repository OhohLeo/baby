import { parsePhotoToken, photoUrl, PHOTO_ID_PATTERN } from '@/utils/photos';

describe('parsePhotoToken', () => {
  it('parses PHOTO:<id> including padded and boundary forms', () => {
    expect(parsePhotoToken('PHOTO:42')).toEqual({ kind: 'photo', id: 42 });
    expect(parsePhotoToken('PHOTO:0')).toEqual({ kind: 'photo', id: 0 });
    expect(parsePhotoToken('PHOTO:000042')).toEqual({ kind: 'photo', id: 42 });
    expect(parsePhotoToken('PHOTO:999999')).toEqual({ kind: 'photo', id: 999999 });
  });

  it('returns failed for PHOTO_FAILED', () => {
    expect(parsePhotoToken('PHOTO_FAILED')).toEqual({ kind: 'failed' });
  });

  it('returns null for malformed or unrelated tokens', () => {
    expect(parsePhotoToken('PHOTO:1000000')).toBeNull();
    expect(parsePhotoToken('PHOTO:abc')).toBeNull();
    expect(parsePhotoToken('PHOTO:')).toBeNull();
    expect(parsePhotoToken('PHOTO:12:34')).toBeNull();
    expect(parsePhotoToken('PONG')).toBeNull();
    expect(parsePhotoToken('WIFI_FAILED')).toBeNull();
    expect(parsePhotoToken('TRANSPORT:idle')).toBeNull();
  });
});

describe('photoUrl', () => {
  it('emits an unpadded path with no query string', () => {
    expect(photoUrl('http://192.168.1.42', 42)).toBe('http://192.168.1.42/photos/42');
    expect(photoUrl('http://192.168.1.42', 0)).toBe('http://192.168.1.42/photos/0');
  });
});

describe('PHOTO_ID_PATTERN', () => {
  it('matches the openapi path pattern', () => {
    expect(PHOTO_ID_PATTERN.test('42')).toBe(true);
    expect(PHOTO_ID_PATTERN.test('000042')).toBe(true);
    expect(PHOTO_ID_PATTERN.test('1000000')).toBe(false);
  });
});
