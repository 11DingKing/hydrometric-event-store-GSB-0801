import { BadRequestException } from '@nestjs/common';
import { decodeWindowCursor, encodeWindowCursor } from './cursor';

describe('window cursor (断点 token)', () => {
  it('round-trips a cursor', () => {
    const cursor = { collectedAt: '2026-08-01T08:00:00.000Z', seq: '12345678901234567890' };
    expect(decodeWindowCursor(encodeWindowCursor(cursor))).toEqual(cursor);
  });

  it('rejects garbage tokens', () => {
    expect(() => decodeWindowCursor('not-a-token!!!')).toThrow(BadRequestException);
    expect(() => decodeWindowCursor(Buffer.from('{"a":1}').toString('base64url'))).toThrow(
      BadRequestException,
    );
    expect(() =>
      decodeWindowCursor(
        Buffer.from(JSON.stringify({ collectedAt: 'not-a-date', seq: '1' })).toString('base64url'),
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      decodeWindowCursor(
        Buffer.from(
          JSON.stringify({ collectedAt: '2026-08-01T08:00:00.000Z', seq: 'abc' }),
        ).toString('base64url'),
      ),
    ).toThrow(BadRequestException);
  });
});
