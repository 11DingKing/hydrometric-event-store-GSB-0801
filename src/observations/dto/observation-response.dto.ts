import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';

export type ObservationWithRelations = Prisma.ObservationGetPayload<{
  include: {
    corrects: { select: { observationId: true } };
    successor: { select: { id: true } };
  };
}>;

export class ObservationResponseDto {
  @ApiProperty({ description: '站点 ID', example: 'station-cd-17' })
  stationId!: string;

  @ApiProperty({ description: '观测业务 ID', example: 'o-003' })
  observationId!: string;

  @ApiProperty({ description: '采集时间 (ISO 8601)', type: String })
  collectedAt!: Date;

  @ApiProperty({ description: '接收时间 (ISO 8601)', type: String })
  receivedAt!: Date;

  @ApiProperty({ description: '观测值（字符串保留小数精度）', example: '4.7900' })
  value!: string;

  @ApiProperty({ description: '单位', example: 'm' })
  unit!: string;

  @ApiProperty({ description: '校正链版本号，初始版本为 1', example: 2 })
  version!: number;

  @ApiPropertyOptional({
    description: '被更正的前一版本观测业务 ID；初始版本为 null',
    nullable: true,
    example: 'o-002',
  })
  correctsObservationId!: string | null;

  @ApiProperty({ description: '校正链根版本观测业务 ID', example: 'o-002' })
  rootObservationId!: string;

  @ApiProperty({ description: '是否为该链当前最新有效版本', example: true })
  isHead!: boolean;

  @ApiProperty({ description: '入库时间 (ISO 8601)', type: String })
  createdAt!: Date;

  static fromPrisma(record: ObservationWithRelations): ObservationResponseDto {
    const dto = new ObservationResponseDto();
    dto.stationId = record.stationId;
    dto.observationId = record.observationId;
    dto.collectedAt = record.collectedAt;
    dto.receivedAt = record.receivedAt;
    dto.value = record.value.toFixed(4);
    dto.unit = record.unit;
    dto.version = record.version;
    dto.correctsObservationId = record.corrects?.observationId ?? null;
    dto.rootObservationId = record.rootObservationId;
    dto.isHead = record.successor === null;
    dto.createdAt = record.createdAt;
    return dto;
  }
}
