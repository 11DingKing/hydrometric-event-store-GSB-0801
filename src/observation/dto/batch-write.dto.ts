import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Min,
  ValidateNested,
} from 'class-validator';

export class ObservationInputDto {
  @ApiProperty({ example: 'o-001', description: 'Device-assigned observation id (idempotency key)' })
  @IsString()
  @Length(1, 128)
  obsId!: string;

  @ApiProperty({ example: 21.4, description: 'Measured value' })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(-999999)
  value!: number;

  @ApiProperty({ example: 'mm', description: 'Unit of the value (e.g. mm, m)' })
  @IsString()
  @Length(1, 32)
  unit!: string;

  @ApiProperty({
    example: '2026-08-01T10:00:00.000Z',
    description: 'When the measurement was collected at the device',
  })
  @IsDateString()
  collectedAt!: string;

  @ApiProperty({
    example: '2026-08-01T10:05:00.000Z',
    description: 'When the server/network received the record (independent from collectedAt)',
  })
  @IsDateString()
  receivedAt!: string;

  @ApiPropertyOptional({
    example: 'bp-0001',
    description: 'Opaque resumable-upload / incremental-sync cursor carried by the station',
  })
  @IsOptional()
  @IsString()
  @Length(1, 256)
  breakpointToken?: string;

  @ApiPropertyOptional({
    example: 'o-002',
    description:
      'obsId of the logical observation this record corrects. When present the record is appended as a new version to that chain; the previous values are preserved.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 128)
  correctsObsId?: string;

  @ApiPropertyOptional({
    example: 'o-003',
    description:
      'Optimistic-concurrency guard. When correcting, the request only succeeds if the current chain head has this obsId. If another correction advanced the chain first, the server rejects the batch with STALE_CHAIN_HEAD and returns the current head.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 128)
  expectedHeadObservationId?: string;
}

export class BatchWriteDto {
  @ApiPropertyOptional({
    example: 'batch-20260801-003',
    description:
      'Client-supplied idempotency key for the whole batch. A replay with the same batchId and identical payload returns the original result; a different payload with the same batchId is rejected as a token conflict.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 128)
  batchId?: string;

  @ApiProperty({ type: [ObservationInputDto], description: 'Observations to ingest (all-or-nothing)' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ObservationInputDto)
  observations!: ObservationInputDto[];
}
