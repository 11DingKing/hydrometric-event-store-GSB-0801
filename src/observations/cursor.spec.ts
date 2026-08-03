import { Cursor } from './cursor';

describe('Cursor', () => {
  it('round-trips a seq through encode/decode', () => {
    const encoded = Cursor.encode(42n);
    expect(typeof encoded).toBe('string');
    expect(Cursor.decode(encoded)).toBe(42n);
  });

  it('handles large bigint seq values', () => {
    const big = 9007199254740993n; // beyond Number.MAX_SAFE_INTEGER
    expect(Cursor.decode(Cursor.encode(big))).toBe(big);
  });

  it('rejects malformed cursors', () => {
    expect(() => Cursor.decode('not-base64-!!!')).toThrow('malformed cursor');
    const wrongPrefix = Buffer.from('id:5', 'utf8').toString('base64url');
    expect(() => Cursor.decode(wrongPrefix)).toThrow('malformed cursor');
    const nonNumeric = Buffer.from('seq:abc', 'utf8').toString('base64url');
    expect(() => Cursor.decode(nonNumeric)).toThrow('malformed cursor');
  });

  it('produces opaque (non-plaintext) cursors', () => {
    expect(Cursor.encode(7n)).not.toContain('seq');
    expect(Cursor.encode(7n)).not.toContain('7');
  });
});
