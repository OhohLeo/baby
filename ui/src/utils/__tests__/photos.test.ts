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

  it('keeps the full tier byte-identical to the pre-feature URL', () => {
    // Load-bearing, not cosmetic: browser HTTP cache entries, Fresco's
    // URI-keyed disk cache, the Prism mock and the existing Playwright route
    // all key on this exact string. The contract's `default: full` is what
    // makes omitting the parameter correct.
    expect(photoUrl('http://192.168.1.42', 42, 'full')).toBe('http://192.168.1.42/photos/42');
    expect(photoUrl('http://192.168.1.42', 42, 'full')).toBe(photoUrl('http://192.168.1.42', 42));
  });

  it('asks for the preview level with the contract wire value', () => {
    // `thumb` is this app's internal layer name; `preview` is the contract's
    // enum value. The wire must never see `thumb`.
    expect(photoUrl('http://192.168.1.42', 42, 'thumb')).toBe(
      'http://192.168.1.42/photos/42?size=preview',
    );
    expect(photoUrl('http://192.168.1.42', 42, 'thumb')).not.toContain('thumb');
  });
});

describe('PHOTO_ID_PATTERN', () => {
  it('matches the openapi path pattern', () => {
    expect(PHOTO_ID_PATTERN.test('42')).toBe(true);
    expect(PHOTO_ID_PATTERN.test('000042')).toBe(true);
    expect(PHOTO_ID_PATTERN.test('1000000')).toBe(false);
  });
});
