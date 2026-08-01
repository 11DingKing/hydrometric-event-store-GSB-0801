import { BadRequestException } from '@nestjs/common';

// 时间窗 keyset 断点：以 (collectedAt, seq) 为游标，持续写入下分页不漏项、不重复。
export interface WindowCursor {
  collectedAt: string; // ISO-8601
  seq: string; // BigInt 序列化为字符串
}

export function encodeWindowCursor(cursor: WindowCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeWindowCursor(token: string): WindowCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw new BadRequestException('invalid cursor token');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new BadRequestException('invalid cursor token');
  }
  const candidate = parsed as Record<string, unknown>;
  if (typeof candidate.collectedAt !== 'string' || typeof candidate.seq !== 'string') {
    throw new BadRequestException('invalid cursor token');
  }
  if (Number.isNaN(Date.parse(candidate.collectedAt)) || !/^\d+$/.test(candidate.seq)) {
    throw new BadRequestException('invalid cursor token');
  }
  return { collectedAt: candidate.collectedAt, seq: candidate.seq };
}
