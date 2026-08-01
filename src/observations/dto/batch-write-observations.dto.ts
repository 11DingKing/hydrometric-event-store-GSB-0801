import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { ObservationItemDto } from './observation-item.dto';

export class BatchWriteObservationsDto {
  @ApiProperty({ description: '站点 ID', example: 'station-cd-17' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  stationId!: string;

  @ApiProperty({ description: '本批次观测条目', type: [ObservationItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ObservationItemDto)
  items!: ObservationItemDto[];

  @ApiPropertyOptional({
    description: '断点 token：上一批次返回的 nextCursor，用于断点续传。服务端幂等处理重复数据。',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}
