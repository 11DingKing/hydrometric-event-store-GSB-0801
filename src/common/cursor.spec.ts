import { BadRequestException } from '@nestjs/common';
import { decodeCursor, encodeCursor, tryDecodeCursor } from './cursor';

describe('cursor (breakpoint token)', () => {
  it('round-trips a bigint sequence', () => {
    const token = encodeCursor(42n);
    expect(typeof token).toBe('string');
    expect(decodeCursor(token)).toBe(42n);
  });

  it('round-trips a large bigint sequence', () => {
    const value = 9_007_199_254_740_991_123n;
    expect(decodeCursor(encodeCursor(value))).toBe(value);
  });

  it('tryDecodeCursor returns undefined for empty/undefined input', () => {
    expect(tryDecodeCursor(undefined)).toBeUndefined();
    expect(tryDecodeCursor('')).toBeUndefined();
  });

  it('rejects malformed tokens', () => {
    expect(() => decodeCursor('not-base64-json!!!')).toThrow(BadRequestException);
  });

  it('rejects JSON with wrong shape', () => {
    const token = Buffer.from(JSON.stringify({ v: 2, seq: '1' })).toString('base64url');
    expect(() => decodeCursor(token)).toThrow(BadRequestException);
  });

  it('rejects non-numeric sequence', () => {
    const token = Buffer.from(JSON.stringify({ v: 1, seq: 'abc' })).toString('base64url');
    expect(() => decodeCursor(token)).toThrow(BadRequestException);
  });
});
