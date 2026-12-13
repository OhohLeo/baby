import { parseCsvPairs, parseStatusToken } from '@/utils/status-token';

// These assertions pin the ONE rule that both transports and the firmware agree
// on: split on the FIRST colon. It is not stylistic — an SSID may not contain
// ':' but a Wi-Fi password may, so splitting anywhere else silently truncates
// every password with a colon in it.

describe('parseStatusToken', () => {
  it('leaves a bare token without an argument', () => {
    expect(parseStatusToken('WIFI_FAILED')).toEqual({ token: 'WIFI_FAILED' });
    expect(parseStatusToken('PONG').arg).toBeUndefined();
  });

  it('splits on the first colon', () => {
    expect(parseStatusToken('TRANSPORT:wifi_sta')).toEqual({
      token: 'TRANSPORT',
      arg: 'wifi_sta',
    });
  });

  it('keeps later colons inside the argument', () => {
    expect(parseStatusToken('WIFI_READY:192.168.1.5:8080').arg).toBe('192.168.1.5:8080');
  });

  it('does not further parse a CSV argument', () => {
    const csv = 'light_frequency=hz50,exposure_bias=0,orientation=normal';
    expect(parseStatusToken(`CAM:${csv}`).arg).toBe(csv);
  });

  it('preserves an empty argument, which means zero results for NETWORKS', () => {
    // The literal "NETWORKS:" is the device's zero-networks sentinel; collapsing
    // it to a bare token would make "no networks" indistinguishable from a token
    // that never carried an argument.
    expect(parseStatusToken('NETWORKS:')).toEqual({ token: 'NETWORKS', arg: '' });
  });
});

describe('parseCsvPairs', () => {
  it('splits pairs on , and each pair on its FIRST =', () => {
    const fields = parseCsvPairs('set=1,utc=1765625400,note=a=b');
    expect([...fields]).toEqual([
      ['set', '1'],
      ['utc', '1765625400'],
      ['note', 'a=b'],
    ]);
  });

  it('keeps an empty value, which is distinct from a missing key', () => {
    const fields = parseCsvPairs('utc=,set=0');
    expect(fields.get('utc')).toBe('');
    expect(fields.has('utc_offset')).toBe(false);
  });

  it('skips pairs with no = or an empty key', () => {
    expect([...parseCsvPairs('garbage,=1,,set=0,=')]).toEqual([['set', '0']]);
  });

  it('returns an empty map for an empty body', () => {
    expect(parseCsvPairs('').size).toBe(0);
  });

  it('keeps the last value of a repeated key', () => {
    expect(parseCsvPairs('set=0,set=1').get('set')).toBe('1');
  });

  it('does not trim or otherwise reinterpret values', () => {
    expect(parseCsvPairs('utc= 17').get('utc')).toBe(' 17');
  });
});
