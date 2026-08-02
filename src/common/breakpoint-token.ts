/**
 * Breakpoint token handling.
 *
 * A breakpoint token is an opaque, URL-safe cursor. The server is the only
 * producer and consumer of its contents; clients must treat it as an opaque
 * string and pass it back verbatim on the next request.
 *
 * Internally the token carries the last seen internal observation id (the
 * monotonic auto-increment surrogate key). This makes resumable / incremental
 * reads strictly lossless under concurrent writes: any record inserted after
 * the cursor was issued has a greater id and will be returned on the next
 * page, while records with smaller ids are never re-emitted.
 */

const TOKEN_PREFIX = 'h1';

export interface BreakpointCursor {
  /** Last internal observation id delivered to the client. */
  afterId: bigint;
}

export function encodeToken(cursor: BreakpointCursor): string {
  const payload = Buffer.from(
    JSON.stringify({ id: cursor.afterId.toString() }),
    'utf8',
  ).toString('base64url');
  return `${TOKEN_PREFIX}.${payload}`;
}

export function decodeToken(token: string): BreakpointCursor {
  const parts = token.split('.');
  if (parts.length !== 2 || parts[0] !== TOKEN_PREFIX) {
    throw new InvalidBreakpointTokenError(token);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new InvalidBreakpointTokenError(token);
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as { id?: unknown }).id !== 'string' ||
    !/^\d+$/.test((parsed as { id: string }).id)
  ) {
    throw new InvalidBreakpointTokenError(token);
  }
  return { afterId: BigInt((parsed as { id: string }).id) };
}

export class InvalidBreakpointTokenError extends Error {
  constructor(token: string) {
    super(`Invalid breakpoint token: ${token}`);
    this.name = 'InvalidBreakpointTokenError';
  }
}
