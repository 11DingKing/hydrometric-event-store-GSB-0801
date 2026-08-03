import { createHash } from 'node:crypto';
import { IngestObservationItemDto } from './dto/ingest-batch.dto';

/**
 * 批次载荷指纹：规范化（字段固定顺序、可选字段补 null）后取 sha256。
 * 同一 batchId 重投时据此判定“相同载荷回放”还是“token 冲突”。
 */
export function hashIngestItems(items: IngestObservationItemDto[]): string {
  const canonical = items.map((i) => ({
    observationId: i.observationId,
    type: i.type,
    value: i.value,
    unit: i.unit,
    collectedAt: i.collectedAt,
    receivedAt: i.receivedAt,
    supersedesObservationId: i.supersedesObservationId ?? null,
    expectedHeadObservationId: i.expectedHeadObservationId ?? null,
  }));
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}
