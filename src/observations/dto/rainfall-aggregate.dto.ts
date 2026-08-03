import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

/**
 * Query for cumulative rainfall computed over COLLECTION time. Only the valid
 * (current-tip) version of each correction chain contributes, so a corrected
 * reading is counted once at its latest value and superseded versions are
 * excluded. Late-arriving observations (received after the fact but with an
 * earlier collectedAt) are placed by their collectedAt, so they are never
 * skipped.
 */
export class RainfallAggregateQueryDto {
  @ApiPropertyOptional({
    example: '2026-08-01T00:00:00.000Z',
    description: 'Inclusive lower bound on collectedAt.',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    example: '2026-08-01T23:59:59.999Z',
    description: 'Inclusive upper bound on collectedAt.',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class RainfallBucket {
  @ApiProperty({ example: 'o-001' })
  observationId!: string;

  @ApiProperty({ example: '2026-08-01T07:50:00.000Z' })
  collectedAt!: Date;

  @ApiProperty({ example: '3.200000', description: 'Valid value contributed by this lineage.' })
  value!: string;

  @ApiProperty({ example: '24.600000', description: 'Running total up to and including this reading.' })
  runningTotal!: string;
}

export class RainfallAggregateResult {
  @ApiProperty({ example: 'aggregate-0801-01' })
  aggregateId!: string;

  @ApiProperty({ example: 'station-cd-17' })
  stationId!: string;

  @ApiPropertyOptional({ nullable: true })
  from!: string | null;

  @ApiPropertyOptional({ nullable: true })
  to!: string | null;

  @ApiProperty({ example: 2, description: 'Number of valid lineages counted.' })
  count!: number;

  @ApiProperty({ example: '24.600000', description: 'Total cumulative rainfall.' })
  total!: string;

  @ApiProperty({ example: 'mm' })
  unit!: string;

  @ApiProperty({ type: RainfallBucket, isArray: true })
  buckets!: RainfallBucket[];
}
