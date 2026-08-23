import {
  DEFAULT_CAMERA_SETTINGS,
  parseCameraSettingsObject,
  parseCameraSettingsToken,
  writableSettings,
} from '@/utils/camera-settings';

const FULL =
  'CAM:light_frequency=hz50,exposure_bias=0,low_light=auto,orientation=normal,' +
  'sensor=OV3660,resolution=2048x1536,jpeg_quality=10';

describe('parseCameraSettingsToken', () => {
  it('parses the device payload, prefix and all', () => {
    const parsed = parseCameraSettingsToken(FULL);
    expect(parsed).toEqual({
      light_frequency: 'hz50',
      exposure_bias: 0,
      low_light: 'auto',
      orientation: 'normal',
      sensor: 'OV3660',
      resolution: '2048x1536',
      jpeg_quality: 10,
    });
  });

  it('accepts the csv body without the CAM: prefix', () => {
    expect(parseCameraSettingsToken(FULL.slice('CAM:'.length))).not.toBeNull();
  });

  // The device may add read-only facts over time; the contract says unknown
  // keys must be ignored so that cannot break an older app.
  it('ignores keys it does not know', () => {
    const parsed = parseCameraSettingsToken(`${FULL},future_field=whatever`);
    expect(parsed?.light_frequency).toBe('hz50');
  });

  it('does not care about field order', () => {
    const reversed = FULL.slice('CAM:'.length).split(',').reverse().join(',');
    expect(parseCameraSettingsToken(reversed)?.sensor).toBe('OV3660');
  });

  // A partial report is a malformed token. Rendering half of it would show the
  // user settings the device never claimed, so it is rejected wholesale.
  it.each([
    ['missing a writable field', 'light_frequency=hz50,low_light=auto,orientation=normal'],
    ['unknown enum value', FULL.replace('hz50', 'hz99')],
    ['out-of-range bias', FULL.replace('exposure_bias=0', 'exposure_bias=9')],
    ['non-integer bias', FULL.replace('exposure_bias=0', 'exposure_bias=1.5')],
    ['empty payload', 'CAM:'],
    ['garbage', 'not a settings token'],
  ])('rejects %s', (_label, payload) => {
    expect(parseCameraSettingsToken(payload)).toBeNull();
  });

  // Number('') and Number(null) are both 0, so a missing bias would read as a
  // valid neutral without an explicit finite check.
  it('does not read an empty exposure_bias as neutral', () => {
    expect(parseCameraSettingsToken(FULL.replace('exposure_bias=0', 'exposure_bias='))).toBeNull();
  });

  it('splits each pair on the FIRST = only', () => {
    const parsed = parseCameraSettingsToken(`${FULL},note=a=b`);
    expect(parsed).not.toBeNull();
  });

  it('reports a missing sensor as unknown rather than failing', () => {
    const noSensor = FULL.replace(',sensor=OV3660', '');
    expect(parseCameraSettingsToken(noSensor)?.sensor).toBe('unknown');
  });
});

describe('parseCameraSettingsObject', () => {
  it('narrows a well-formed HTTP body', () => {
    expect(
      parseCameraSettingsObject({
        light_frequency: 'hz60',
        exposure_bias: -2,
        low_light: 'on',
        orientation: 'rotate180',
        sensor: 'OV2640',
      }),
    ).toMatchObject({ light_frequency: 'hz60', exposure_bias: -2, sensor: 'OV2640' });
  });

  it.each([
    ['null', null],
    ['a string', 'nope'],
    ['an empty object', {}],
    [
      'a bad enum',
      { light_frequency: 'hz1', exposure_bias: 0, low_light: 'on', orientation: 'normal' },
    ],
  ])('rejects %s', (_label, value) => {
    expect(parseCameraSettingsObject(value)).toBeNull();
  });
});

describe('writableSettings', () => {
  it('drops the read-only fields so they are never sent back', () => {
    const report = parseCameraSettingsToken(FULL);
    expect(report).not.toBeNull();
    const writable = writableSettings(report!);
    expect(Object.keys(writable).sort()).toEqual([
      'exposure_bias',
      'light_frequency',
      'low_light',
      'orientation',
    ]);
  });
});

describe('DEFAULT_CAMERA_SETTINGS', () => {
  // Mirrors the device's own defaults for first paint. If the device default
  // ever changes, this is the copy that goes stale.
  it('matches the device defaults', () => {
    expect(DEFAULT_CAMERA_SETTINGS).toEqual({
      light_frequency: 'hz50',
      exposure_bias: 0,
      low_light: 'auto',
      orientation: 'normal',
    });
  });
});
