import { parseBatteryObject, parseBatteryToken } from '@/utils/battery-status';

const numeric = { supported: true, voltage_mv: 3920, level_pct: 72, charge_state: 'charging' };

describe('battery wire validation', () => {
  it.each([
    ['3920,72,C', numeric],
    ['2500,0,N', { ...numeric, voltage_mv: 2500, level_pct: 0, charge_state: 'not_charging' }],
    [
      '4500,100,F',
      { ...numeric, voltage_mv: 4500, level_pct: 100, charge_state: 'full_estimated' },
    ],
    ['3920,72,U', { ...numeric, charge_state: 'unknown' }],
    ['2500,0,U', { ...numeric, voltage_mv: 2500, level_pct: 0, charge_state: 'unknown' }],
    ['4500,100,U', { ...numeric, voltage_mv: 4500, level_pct: 100, charge_state: 'unknown' }],
    ['-1,-1,U', { supported: true, voltage_mv: null, level_pct: null, charge_state: 'unknown' }],
    [
      '-1,-1,X',
      { supported: false, voltage_mv: null, level_pct: null, charge_state: 'unsupported' },
    ],
  ])('decodes %s identically to HTTP', (csv, status) => {
    expect(parseBatteryToken(`BATTERY:${csv}`)).toEqual(status);
    expect(parseBatteryObject(status)).toEqual(status);
  });

  it.each([
    '3920,72,Z',
    '3920,72,C,1',
    '3920,72',
    '3920.5,72,C',
    '3920,72.1,C',
    '2499,72,C',
    '4501,72,C',
    '3920,101,C',
    '3920,-1,C',
    '-1,-1,C',
    '-1,72,U',
    '3920,-1,U',
    '2499,72,U',
    '4501,72,U',
    '3920,101,U',
    '-1,-1,N',
    '3920,72,X',
    ' 3920,72,C',
    '3920,72,C ',
    '3920x,72,C',
    '3.92e3,72,C',
    '+3920,72,C',
    '3920,72,C\n',
  ])('rejects hostile token %s', (csv) => {
    expect(parseBatteryToken(`BATTERY:${csv}`)).toBeNull();
  });

  it.each([
    null,
    [],
    {},
    { ...numeric, extra: true },
    { ...numeric, supported: false },
    { ...numeric, voltage_mv: null },
    { ...numeric, level_pct: null },
    { ...numeric, voltage_mv: '3920' },
    { ...numeric, level_pct: NaN },
    { ...numeric, voltage_mv: Infinity },
    { ...numeric, level_pct: 2.5 },
    { ...numeric, charge_state: 'full' },
    { ...numeric, charge_state: 'unknown', voltage_mv: null },
    { ...numeric, charge_state: 'unknown', level_pct: null },
    { supported: true, voltage_mv: null, level_pct: null, charge_state: 'unsupported' },
  ])('rejects invalid HTTP data %#', (input) => {
    expect(parseBatteryObject(input)).toBeNull();
  });

  it('ignores another status token', () => {
    expect(parseBatteryToken('CAM:3920,72,C')).toBeNull();
  });
});
