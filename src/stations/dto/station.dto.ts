import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class CreateStationDto {
  @ApiProperty({ example: 'station-cd-17', description: '站点 ID（小写字母/数字/连字符）' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{0,62}$/, {
    message: 'id must be lowercase alphanumeric with dashes, 1-63 chars',
  })
  id!: string;

  @ApiProperty({ example: '成都 17 号水文站' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;
}

export class StationDto {
  @ApiProperty({ example: 'station-cd-17' })
  id!: string;

  @ApiProperty({ example: '成都 17 号水文站' })
  name!: string;

  @ApiProperty({ example: '2026-08-01T00:00:00.000Z' })
  createdAt!: string;
}
