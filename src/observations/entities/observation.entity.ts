import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MeasurementType, Observation } from '@prisma/client';

export class ObservationEntity {
  @ApiProperty({ example: '42', description: 'Monotonic ordering key (stringified BigInt).' })
  seq!: string;

  @ApiProperty({ example: 'o-003' })
  observationId!: string;

  @ApiProperty({ example: 'station-cd-17' })
  stationId!: string;

  @ApiProperty({ enum: MeasurementType })
  measurementType!: MeasurementType;

  @ApiProperty({ example: '4.790000' })
  value!: string;

  @ApiProperty({ example: 'm' })
  unit!: string;

  @ApiProperty()
  collectedAt!: Date;

  @ApiProperty()
  receivedAt!: Date;

  @ApiPropertyOptional({ nullable: true, example: 'o-002' })
  correctsObservationId!: string | null;

  @ApiPropertyOptional({ nullable: true, example: null })
  supersededBy!: string | null;

  @ApiPropertyOptional({ nullable: true })
  resumeToken!: string | null;

  @ApiProperty()
  createdAt!: Date;

  static fromModel(model: Observation): ObservationEntity {
    const entity = new ObservationEntity();
    entity.seq = model.seq.toString();
    entity.observationId = model.observationId;
    entity.stationId = model.stationId;
    entity.measurementType = model.measurementType;
    entity.value = model.value.toString();
    entity.unit = model.unit;
    entity.collectedAt = model.collectedAt;
    entity.receivedAt = model.receivedAt;
    entity.correctsObservationId = model.correctsObservationId;
    entity.supersededBy = model.supersededBy;
    entity.resumeToken = model.resumeToken;
    entity.createdAt = model.createdAt;
    return entity;
  }
}

export class ObservationPage {
  @ApiProperty({ type: ObservationEntity, isArray: true })
  items!: ObservationEntity[];

  @ApiPropertyOptional({
    nullable: true,
    description: 'Cursor for the next page, or null when exhausted.',
  })
  nextCursor!: string | null;
}
