import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';

export class CreateStationDto {
  @ApiProperty({ example: 'station-cd-17', description: 'Unique station id.' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'id may only contain letters, digits, "-" and "_"',
  })
  id!: string;

  @ApiProperty({ example: 'Chengdu Gauge 17' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional({ example: 30.65 })
  @IsOptional()
  @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional({ example: 104.06 })
  @IsOptional()
  @IsLongitude()
  longitude?: number;
}
