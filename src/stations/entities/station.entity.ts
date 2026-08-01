import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Station } from '@prisma/client';

export class StationEntity {
  @ApiProperty({ example: 'station-cd-17' })
  id!: string;

  @ApiProperty({ example: 'Chengdu Gauge 17' })
  name!: string;

  @ApiPropertyOptional({ example: 30.65, nullable: true })
  latitude!: number | null;

  @ApiPropertyOptional({ example: 104.06, nullable: true })
  longitude!: number | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;

  static fromModel(model: Station): StationEntity {
    const entity = new StationEntity();
    entity.id = model.id;
    entity.name = model.name;
    entity.latitude = model.latitude;
    entity.longitude = model.longitude;
    entity.createdAt = model.createdAt;
    entity.updatedAt = model.updatedAt;
    return entity;
  }
}
