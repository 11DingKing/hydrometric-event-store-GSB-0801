import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Max, Min } from 'class-validator';

export class WindowQueryDto {
  @ApiPropertyOptional({ example: '2026-08-01T00:00:00.000Z', description: '窗口下界（含），按采集时间 collectedAt' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ example: '2026-08-02T00:00:00.000Z', description: '窗口上界（不含）' })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ enum: ['rainfall', 'water_level'], description: '按观测类型过滤' })
  @IsOptional()
  @IsIn(['rainfall', 'water_level'])
  type?: 'rainfall' | 'water_level';

  @ApiPropertyOptional({
    enum: ['effective', 'all'],
    default: 'effective',
    description: 'effective=默认，仅最新有效版本；all=完整历史（含被更正的旧版本）',
  })
  @IsOptional()
  @IsIn(['effective', 'all'])
  view?: 'effective' | 'all';

  @ApiPropertyOptional({ default: 100, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;

  @ApiPropertyOptional({ description: '上一页返回的 nextCursor（keyset 断点 token）' })
  @IsOptional()
  @IsString()
  cursor?: string;
}
