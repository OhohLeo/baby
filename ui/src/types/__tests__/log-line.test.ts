import { LogLineReassembler } from '@/types/log-line';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('LogLineReassembler', () => {
  it('emits one line per terminator', () => {
    const r = new LogLineReassembler();
    expect(r.push(bytes('hello\n'))).toEqual(['hello']);
  });

  it('emits every line in a coalesced notification', () => {
    const r = new LogLineReassembler();
    // The contract forbids coalescing, but a second line must never be left
    // stranded in the buffer waiting for a notification that may never come.
    expect(r.push(bytes('one\ntwo\n'))).toEqual(['one', 'two']);
    expect(r.pendingBytes).toBe(0);
  });

  it('buffers a line split across notifications', () => {
    const r = new LogLineReassembler();
    expect(r.push(bytes('par'))).toEqual([]);
    expect(r.push(bytes('tial\n'))).toEqual(['partial']);
  });

  it('decodes multibyte UTF-8, including across a split', () => {
    const r = new LogLineReassembler();
    const utf8 = bytes('café — été\n');
    expect(r.push(utf8)).toEqual(['café — été']);

    // Split mid-sequence: 'é' is 0xC3 0xA9, so the two halves land in
    // different notifications.
    const split = bytes('café\n');
    const cut = split.length - 2;
    expect(r.push(split.subarray(0, cut))).toEqual([]);
    expect(r.push(split.subarray(cut))).toEqual(['café']);
  });

  it('caps in bytes, not UTF-16 code units', () => {
    const r = new LogLineReassembler(8);
    // Four 'é' = 8 bytes but only 4 JS chars; the 9th byte trips the cap.
    expect(r.push(bytes('éééé'))).toEqual([]);
    expect(r.push(bytes('x'))).toEqual(['éééé']);
  });

  it('discards the tail of an over-cap line instead of emitting it as a line', () => {
    const r = new LogLineReassembler(4);
    expect(r.push(bytes('abcdefgh'))).toEqual(['abcd']);
    // The remainder is dropped up to the terminator — a fragment must never
    // surface as if it were a complete line.
    expect(r.push(bytes('ijk\nnext\n'))).toEqual(['next']);
  });

  it('clear() drops buffered bytes', () => {
    const r = new LogLineReassembler();
    r.push(bytes('partial'));
    r.clear();
    expect(r.pendingBytes).toBe(0);
    expect(r.push(bytes('fresh\n'))).toEqual(['fresh']);
  });
});
