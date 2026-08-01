import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateStationDto {
  @ApiProperty({ description: '站点业务 ID', example: 'station-cd-17' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  stationId!: string;

  @ApiPropertyOptional({ description: '站点名称', example: '成都 17 号雨量站' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;
}
