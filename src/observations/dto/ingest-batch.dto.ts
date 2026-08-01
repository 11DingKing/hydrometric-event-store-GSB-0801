import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export enum ObservationTypeInput {
  RAINFALL = 'rainfall',
  WATER_LEVEL = 'water_level',
}

const OBSERVATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$/;

export class IngestObservationItemDto {
  @ApiProperty({ example: 'o-001', description: '客户端观测 ID（站内幂等键）' })
  @IsString()
  @Matches(OBSERVATION_ID_PATTERN)
  observationId!: string;

  @ApiProperty({ enum: ObservationTypeInput, example: 'rainfall' })
  @IsEnum(ObservationTypeInput)
  type!: ObservationTypeInput;

  @ApiProperty({ example: 21.4, description: '观测值' })
  @IsNumber({ allowInfinity: false, allowNaN: false })
  value!: number;

  @ApiProperty({ example: 'mm', enum: ['mm', 'm'], description: '单位：雨量 mm，水位 m' })
  @IsIn(['mm', 'm'])
  unit!: string;

  @ApiProperty({ example: '2026-08-01T08:00:00.000Z', description: '采集时间（ISO-8601）' })
  @IsISO8601()
  collectedAt!: string;

  @ApiProperty({ example: '2026-08-01T08:05:23.000Z', description: '接收时间（ISO-8601，与采集时间彼此独立）' })
  @IsISO8601()
  receivedAt!: string;

  @ApiPropertyOptional({
    example: 'o-002',
    description: '更正：指向被更正观测的 observationId。未携带 expectedHeadObservationId 时，服务端会将本次更正线性化到该链当前链头之后',
  })
  @IsOptional()
  @IsString()
  @Matches(OBSERVATION_ID_PATTERN)
  supersedesObservationId?: string;

  @ApiPropertyOptional({
    example: 'o-003',
    description:
      '乐观并发：声明客户端看到的链头。仅当写入时链头仍等于该值，更正才推进链头；' +
      '否则该条返回 STALE_CHAIN_HEAD 并附上当前链头（需以当前链头为 expectedHead 重试）。必须与 supersedesObservationId 一起使用',
  })
  @IsOptional()
  @IsString()
  @Matches(OBSERVATION_ID_PATTERN)
  expectedHeadObservationId?: string;
}

export class IngestBatchDto {
  @ApiPropertyOptional({
    example: 'batch-20260801-001',
    description:
      '断点 token：客户端批次标识。同一 token + 相同载荷重投 → 回放首次逐条结果（replay=true）；' +
      '同一 token + 不同载荷 → 409 BATCH_TOKEN_CONFLICT',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  batchId?: string;

  @ApiProperty({ type: [IngestObservationItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => IngestObservationItemDto)
  items!: IngestObservationItemDto[];
}
