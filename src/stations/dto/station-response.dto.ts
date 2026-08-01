import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { Station } from '@prisma/client';

export class StationResponseDto {
  @ApiProperty({ description: '站点业务 ID', example: 'station-cd-17' })
  stationId!: string;

  @ApiPropertyOptional({ description: '站点名称', nullable: true })
  name!: string | null;

  @ApiProperty({ description: '创建时间 (ISO 8601)', type: String })
  createdAt!: Date;

  @ApiProperty({ description: '更新时间 (ISO 8601)', type: String })
  updatedAt!: Date;

  static fromPrisma(station: Station): StationResponseDto {
    const dto = new StationResponseDto();
    dto.stationId = station.id;
    dto.name = station.name;
    dto.createdAt = station.createdAt;
    dto.updatedAt = station.updatedAt;
    return dto;
  }
}
