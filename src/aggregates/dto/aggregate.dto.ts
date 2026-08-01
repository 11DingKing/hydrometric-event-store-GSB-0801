import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsOptional } from 'class-validator';

export class AggregateQueryDto {
  @ApiPropertyOptional({ example: '2026-08-01T00:00:00.000Z', description: '窗口下界（含），按采集时间 collectedAt' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ example: '2026-08-02T00:00:00.000Z', description: '窗口上界（不含）' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class AggregatePointDto {
  @ApiProperty({ example: '2026-08-01T07:50:00.000Z' })
  collectedAt!: string;

  @ApiProperty({ example: 'o-004', description: '该累计点对应的有效版本（链头）' })
  observationId!: string;

  @ApiProperty({ example: 3.6, description: '本点雨量（mm）' })
  value!: number;

  @ApiProperty({ example: 3.6, description: '截至本点的累计雨量（mm，按采集时间升序累加）' })
  cumulative!: number;
}

export class CumulativeRainfallResponseDto {
  @ApiProperty({ example: 'aggregate-0801-01' })
  aggregateId!: string;

  @ApiProperty({ example: 'station-cd-17' })
  stationId!: string;

  @ApiProperty({ example: 'cumulative_rainfall' })
  kind!: string;

  @ApiProperty({ example: 'mm' })
  unit!: string;

  @ApiProperty({ nullable: true })
  from!: string | null;

  @ApiProperty({ nullable: true })
  to!: string | null;

  @ApiProperty({
    example: 'effective',
    description: '数据来源：仅各链有效版本（链头投影）。被更正的旧版本、重复/重放写入均不参与累计',
  })
  source!: string;

  @ApiProperty({ example: 25.0, description: '窗口内累计雨量（mm）' })
  total!: number;

  @ApiProperty({ example: 2 })
  pointCount!: number;

  @ApiProperty({ type: [AggregatePointDto], description: '按采集时间升序的累计序列' })
  points!: AggregatePointDto[];

  @ApiProperty({ example: '2026-08-01T09:30:00.000Z', description: '本次计算的服务端时间（单次语句级快照）' })
  generatedAt!: string;
}
