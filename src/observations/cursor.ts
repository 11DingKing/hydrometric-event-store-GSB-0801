/**
 * Opaque keyset cursor. Encodes the last seen `seq` as a base64url string so
 * clients treat it as opaque and cannot inject arbitrary filters.
 */
export const Cursor = {
  encode(seq: bigint): string {
    return Buffer.from(`seq:${seq.toString()}`, 'utf8').toString('base64url');
  },

  decode(cursor: string): bigint {
    let decoded: string;
    try {
      decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    } catch {
      throw new Error('malformed cursor');
    }
    const prefix = 'seq:';
    if (!decoded.startsWith(prefix)) {
      throw new Error('malformed cursor');
    }
    const raw = decoded.slice(prefix.length);
    if (!/^\d+$/.test(raw)) {
      throw new Error('malformed cursor');
    }
    return BigInt(raw);
  },
};
