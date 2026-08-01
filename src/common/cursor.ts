import { BadRequestException } from '@nestjs/common';

interface ObservationCursorPayload {
  v: 1;
  seq: string;
}

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function fromBase64Url(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

export function encodeCursor(seq: bigint): string {
  const payload: ObservationCursorPayload = { v: 1, seq: seq.toString() };
  return toBase64Url(JSON.stringify(payload));
}

export function decodeCursor(cursor: string): bigint {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(cursor));
  } catch {
    throw new BadRequestException('Invalid breakpoint token');
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as Record<string, unknown>).v !== 1 ||
    typeof (parsed as Record<string, unknown>).seq !== 'string'
  ) {
    throw new BadRequestException('Invalid breakpoint token');
  }

  const seqString = (parsed as ObservationCursorPayload).seq;
  if (!/^\d+$/.test(seqString)) {
    throw new BadRequestException('Invalid breakpoint token');
  }
  return BigInt(seqString);
}

export function tryDecodeCursor(cursor: string | undefined): bigint | undefined {
  if (cursor === undefined || cursor === '') {
    return undefined;
  }
  return decodeCursor(cursor);
}
