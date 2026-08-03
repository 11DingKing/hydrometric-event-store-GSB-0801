import { createHash } from 'node:crypto';
import { ObservationInputDto } from '../observation/dto/batch-write.dto';

/**
 * Canonicalize a batch payload into a stable string and hash it with SHA-256.
 *
 * The canonical form sorts observations by obsId and serializes each record
 * with a fixed key order, so semantically identical payloads produce the same
 * hash regardless of array/key ordering. This hash guards batchId replays
 * against payload tampering.
 */
export function hashPayload(observations: ObservationInputDto[]): string {
  const canonical = observations
    .map((o) => ({
      obsId: o.obsId,
      value: o.value,
      unit: o.unit,
      collectedAt: o.collectedAt,
      receivedAt: o.receivedAt,
      breakpointToken: o.breakpointToken ?? null,
      correctsObsId: o.correctsObsId ?? null,
      expectedHeadObservationId: o.expectedHeadObservationId ?? null,
    }))
    .sort((a, b) => (a.obsId < b.obsId ? -1 : a.obsId > b.obsId ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
