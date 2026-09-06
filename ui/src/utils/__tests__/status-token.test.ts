import { parseStatusToken } from '@/utils/status-token';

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
