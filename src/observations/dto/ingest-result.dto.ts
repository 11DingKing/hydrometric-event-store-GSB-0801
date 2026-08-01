import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum IngestOutcome {
  /** The observation (original or correction) was written. */
  APPLIED = 'applied',
  /** Same (stationId, observationId) already existed; no-op. */
  DUPLICATE = 'duplicate',
  /**
   * A correction lost a race: the target version was already superseded by
   * another correction, so this write cannot form a fork.
   */
  CONFLICT = 'conflict',
  /**
   * The record is well-formed but cannot be applied against current state,
   * e.g. it references a target observation id that does not exist (dangling
   * correction) or targets a station mismatch.
   */
  REJECTED = 'rejected',
  /**
   * A correction carried expectedHeadObservationId, but the lineage's current
   * head had already advanced (a concurrent correction won). The response
   * includes the current head so the client can rebase and retry.
   */
  STALE_CHAIN_HEAD = 'STALE_CHAIN_HEAD',
  /** Unexpected error while processing this single record. */
  ERROR = 'error',
}

export class IngestRecordResult {
  @ApiProperty({ example: 'o-003' })
  observationId!: string;

  @ApiProperty({ enum: IngestOutcome })
  outcome!: IngestOutcome;

  @ApiPropertyOptional({
    description: 'The seq assigned to the written row (present when applied).',
    example: '42',
  })
  seq?: string;

  @ApiPropertyOptional({
    description:
      'Current head observation id of the target lineage. Present on ' +
      'STALE_CHAIN_HEAD and CONFLICT so the client can rebase.',
    example: 'o-005',
  })
  currentHead?: string;

  @ApiPropertyOptional({ description: 'Human-readable reason for non-applied outcomes.' })
  reason?: string;
}

export class IngestBatchResult {
  @ApiProperty({ example: 4 })
  received!: number;

  @ApiProperty({ example: 2 })
  applied!: number;

  @ApiProperty({ example: 1 })
  duplicates!: number;

  @ApiProperty({ example: 0 })
  conflicts!: number;

  @ApiProperty({ example: 1 })
  rejected!: number;

  @ApiProperty({ example: 0 })
  staleChainHeads!: number;

  @ApiProperty({ example: 0 })
  errors!: number;

  @ApiPropertyOptional({
    description:
      'True when this response was replayed from a previously stored result ' +
      'for the same batchId (idempotent re-send).',
    example: false,
  })
  replayed?: boolean;

  @ApiProperty({ type: IngestRecordResult, isArray: true })
  results!: IngestRecordResult[];
}
