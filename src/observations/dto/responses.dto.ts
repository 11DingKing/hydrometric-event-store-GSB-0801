import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ObservationType } from '@prisma/client';

export class ObservationVersionDto {
  @ApiProperty({ example: '42', description: '服务端单调摄入序号' })
  seq!: string;

  @ApiProperty({ example: 'o-003' })
  observationId!: string;

  @ApiProperty({ example: 'o-002', description: '校正链根（链上首条观测的 observationId）' })
  chainRootObservationId!: string;

  @ApiProperty({ enum: ObservationType, example: 'WATER_LEVEL' })
  type!: ObservationType;

  @ApiProperty({ example: 4.79 })
  value!: number;

  @ApiProperty({ example: 'm' })
  unit!: string;

  @ApiProperty({ example: '2026-08-01T08:00:00.000Z' })
  collectedAt!: string;

  @ApiProperty({ example: '2026-08-01T08:05:23.000Z' })
  receivedAt!: string;

  @ApiProperty({ nullable: true, example: 'o-002', description: '本版本直接更正的前一版本；null 表示链根' })
  supersedesObservationId!: string | null;
}

export class EffectiveObservationDto extends ObservationVersionDto {
  @ApiProperty({ example: 2, description: '该链当前版本数' })
  versionCount!: number;
}

export class IngestItemResultDto {
  @ApiProperty({ example: 'o-003' })
  observationId!: string;

  @ApiProperty({
    enum: ['created', 'corrected', 'duplicate', 'rejected'],
    example: 'corrected',
    description: 'created=新链；corrected=更正入链；duplicate=幂等重放（未产生新数据）；rejected=逐条拒绝（不影响批次其他条目）',
  })
  status!: 'created' | 'corrected' | 'duplicate' | 'rejected';

  @ApiPropertyOptional({ nullable: true, example: 'BROKEN_CHAIN_REFERENCE' })
  code!: string | null;

  @ApiPropertyOptional({ nullable: true })
  message!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 'o-005',
    description: '仅 STALE_CHAIN_HEAD 时返回：写入时刻的当前链头，作为重试时的 expectedHeadObservationId',
  })
  currentHeadObservationId!: string | null;

  @ApiPropertyOptional({ nullable: true, type: ObservationVersionDto })
  record!: ObservationVersionDto | null;
}

export class IngestCountsDto {
  @ApiProperty() created!: number;
  @ApiProperty() corrected!: number;
  @ApiProperty() duplicate!: number;
  @ApiProperty() rejected!: number;
}

export class IngestBatchResponseDto {
  @ApiProperty({ example: 'station-cd-17' })
  stationId!: string;

  @ApiProperty({ nullable: true, example: 'batch-20260801-001' })
  batchId!: string | null;

  @ApiProperty({ example: false, description: '断点 token 是否已被登记过（即本次为重试）' })
  replay!: boolean;

  @ApiProperty({ example: 3 })
  processed!: number;

  @ApiProperty({ type: IngestCountsDto })
  counts!: IngestCountsDto;

  @ApiProperty({ type: [IngestItemResultDto] })
  results!: IngestItemResultDto[];
}

export class WindowResponseDto {
  @ApiProperty({ enum: ['effective', 'all'] })
  view!: 'effective' | 'all';

  @ApiProperty({ type: [ObservationVersionDto] })
  items!: ObservationVersionDto[];

  @ApiProperty({ nullable: true, description: '下一页断点 token；null 表示已到末页' })
  nextCursor!: string | null;
}

export class ChainHistoryDto {
  @ApiProperty({ example: 'station-cd-17' })
  stationId!: string;

  @ApiProperty({ example: 'o-002' })
  chainRootObservationId!: string;

  @ApiProperty({ example: 'o-003', description: '当前有效版本的 observationId' })
  currentObservationId!: string;

  @ApiProperty({ example: 2 })
  versionCount!: number;

  @ApiProperty({ type: [ObservationVersionDto], description: '完整校正链，按摄入顺序（即链序）升序' })
  versions!: ObservationVersionDto[];
}

export class CurrentResponseDto {
  @ApiProperty({ type: [EffectiveObservationDto], description: '每个观测类型的当前有效值（按采集时间最新）' })
  items!: EffectiveObservationDto[];
}
