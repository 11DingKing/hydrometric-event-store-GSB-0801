import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ObservationDto {
  @ApiProperty({ description: 'Internal surrogate id (string to stay JSON-safe)' })
  id!: string;

  @ApiProperty({ example: 'o-001' })
  obsId!: string;

  @ApiProperty({ example: 'station-cd-17' })
  stationId!: string;

  @ApiProperty()
  collectedAt!: string;

  @ApiProperty()
  receivedAt!: string;

  @ApiProperty({ example: 21.4 })
  value!: number;

  @ApiProperty({ example: 'mm' })
  unit!: string;

  @ApiPropertyOptional()
  breakpointToken!: string | null;

  @ApiPropertyOptional({ description: 'Internal id of the previous version this record corrects' })
  correctsId!: string | null;

  @ApiProperty({ description: 'Root id of the correction chain this version belongs to' })
  rootId!: string;

  @ApiProperty({ example: 1, description: '1-based version within the chain' })
  version!: number;

  @ApiProperty()
  createdAt!: string;

  @ApiPropertyOptional({
    type: [ObservationDto],
    description:
      'Full correction chain (only present when includeHistory=true or on the history endpoint). The last element is the current valid version.',
  })
  versions?: ObservationDto[];
}

export class BatchWriteResultDto {
  @ApiProperty({ example: 3, description: 'Number of records newly inserted' })
  inserted!: number;

  @ApiProperty({
    example: 1,
    description:
      'Number of retransmitted records that were already present with identical content and were therefore skipped (idempotent)',
  })
  duplicatesSkipped!: number;

  @ApiProperty({ example: 1, description: 'Number of correction records appended to existing chains' })
  correctionsAppended!: number;

  @ApiProperty({ type: [String], description: 'obsIds of the inserted records' })
  insertedObsIds!: string[];

  @ApiProperty({ type: [String], description: 'obsIds of the skipped duplicate records' })
  duplicateObsIds!: string[];
}

export class PaginatedObservationsDto {
  @ApiProperty({ type: [ObservationDto] })
  items!: ObservationDto[];

  @ApiProperty({ description: 'Opaque cursor for the next page; null when no more data' })
  nextToken!: string | null;

  @ApiProperty({ description: 'Server-side snapshot the page was read from (ISO timestamp)' })
  snapshotAt!: string;
}

export class RainfallAggregateDto {
  @ApiProperty({
    example: 'aggregate-0801-01',
    description: 'Client-supplied aggregate query id echoed back for correlation/idempotency',
  })
  aggregateId!: string;

  @ApiProperty({ example: 'station-cd-17' })
  stationId!: string;

  @ApiProperty({ example: 27.6, description: 'Total rainfall (mm) over the window, using latest valid versions only' })
  total!: number;

  @ApiProperty({ example: 2, description: 'Number of rainfall chains contributing to the total' })
  count!: number;

  @ApiPropertyOptional({ example: '2026-08-01T00:00:00.000Z' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-08-02T00:00:00.000Z' })
  to?: string;

  @ApiProperty({
    type: [ObservationDto],
    description: 'The latest-valid-version heads that contributed to the total, ordered by original collection time',
  })
  items!: ObservationDto[];

  @ApiProperty({ description: 'Server-side snapshot the aggregate was read from (ISO timestamp)' })
  snapshotAt!: string;
}
