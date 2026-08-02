import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StationType } from '@prisma/client';
import { IsEnum, IsOptional, IsString, Length } from 'class-validator';

export class CreateStationDto {
  @ApiProperty({ example: 'station-cd-17', description: 'Business station identifier' })
  @IsString()
  @Length(1, 128)
  id!: string;

  @ApiPropertyOptional({ example: '成都 17 号雨量站' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiProperty({ enum: StationType, example: StationType.RAINFALL })
  @IsEnum(StationType)
  type!: StationType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;
}
