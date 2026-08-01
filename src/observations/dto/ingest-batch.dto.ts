import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { MeasurementType } from '@prisma/client';

export class ObservationInputDto {
  @ApiProperty({ example: 'o-001', description: 'Client-supplied observation id (idempotency key).' })
  @IsString()
  @IsNotEmpty()
  observationId!: string;

  @ApiProperty({ enum: MeasurementType, example: MeasurementType.RAINFALL })
  @IsEnum(MeasurementType)
  measurementType!: MeasurementType;

  @ApiProperty({ example: 21.4, description: 'Measured value.' })
  @IsNumber()
  value!: number;

  @ApiProperty({ example: 'mm', description: 'Unit of the value, e.g. "mm" or "m".' })
  @IsString()
  @IsNotEmpty()
  unit!: string;

  @ApiProperty({ example: '2026-08-01T09:00:00.000Z', description: 'Sensor sampling time.' })
  @IsDateString()
  collectedAt!: string;

  @ApiProperty({ example: '2026-08-01T09:05:00.000Z', description: 'Transport receive time.' })
  @IsDateString()
  receivedAt!: string;

  @ApiPropertyOptional({
    example: 'o-002',
    description:
      'When present, this observation corrects the referenced observation id, ' +
      'extending its correction chain.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  correctsObservationId?: string;

  @ApiPropertyOptional({
    example: 'o-003',
    description:
      'Optimistic-concurrency guard for corrections: the observation id the ' +
      'client believes is the CURRENT head of the target lineage. If the real ' +
      'head differs (a concurrent correction already advanced it) the record is ' +
      'returned as STALE_CHAIN_HEAD together with the current head.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  expectedHeadObservationId?: string;

  @ApiPropertyOptional({ example: 'tkn-2026-08-01-batch-2', description: 'Resume / breakpoint token.' })
  @IsOptional()
  @IsString()
  resumeToken?: string;
}

export class IngestBatchDto {
  @ApiPropertyOptional({
    example: 'batch-20260801-003',
    description:
      'Idempotency key for the whole batch. Re-sending the SAME batchId with an ' +
      'identical payload replays the first stored result; the same batchId with a ' +
      'different payload is rejected as a token conflict (409).',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  batchId?: string;

  @ApiProperty({ type: ObservationInputDto, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ObservationInputDto)
  observations!: ObservationInputDto[];
}
