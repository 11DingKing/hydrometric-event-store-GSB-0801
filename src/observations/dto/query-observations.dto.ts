import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsISO8601, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class QueryObservationsDto {
  @ApiPropertyOptional({ description: '站点 ID（建议必填）' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  stationId?: string;

  @ApiPropertyOptional({ description: '采集时间窗起（含，ISO 8601）' })
  @IsOptional()
  @IsISO8601({ strict: true })
  fromCollectedAt?: string;

  @ApiPropertyOptional({ description: '采集时间窗止（含，ISO 8601）' })
  @IsOptional()
  @IsISO8601({ strict: true })
  toCollectedAt?: string;

  @ApiPropertyOptional({ description: '单位过滤，例如 mm / m' })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  unit?: string;

  @ApiPropertyOptional({ description: '断点 token，上一页返回的 nextCursor' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ description: '每页条数，默认 100，最大 1000', default: 100, minimum: 1, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;

  @ApiPropertyOptional({
    description: '是否展开完整历史：false(默认)仅返回每条逻辑观测的最新有效版本；true 返回全部版本（含已被更正的历史版本）',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }): boolean => {
    if (value === true || value === 'true' || value === '1' || value === '') {
      return true;
    }
    return false;
  })
  @IsBoolean()
  includeHistory?: boolean;
}
