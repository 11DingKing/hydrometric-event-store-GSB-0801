import { ApiProperty } from '@nestjs/swagger';
import { WriteItemStatus } from '../observations.constants';

export class BatchItemResultDto {
  @ApiProperty({ description: '观测业务 ID', example: 'o-003' })
  observationId!: string;

  @ApiProperty({
    description: '处理结果：created=新建观测链；duplicate=重复数据已幂等忽略；corrected=作为新版本追加到校正链；conflict=并发更正冲突(链已前进)；broken_chain=引用的前一版本不存在；error=其他错误',
    enum: WriteItemStatus,
    example: 'corrected',
  })
  status!: WriteItemStatus;

  @ApiProperty({ description: '写入后的校正链版本号；失败时为 null', nullable: true, example: 2 })
  version!: number | null;

  @ApiProperty({ description: '被更正的前一版本观测业务 ID；仅 corrected 有值', nullable: true, example: 'o-002' })
  correctsObservationId!: string | null;

  @ApiProperty({ description: '错误信息（如有）', nullable: true, required: false })
  error?: string;

  constructor(init: {
    observationId: string;
    status: WriteItemStatus;
    version?: number | null;
    correctsObservationId?: string | null;
    error?: string;
  }) {
    this.observationId = init.observationId;
    this.status = init.status;
    this.version = init.version ?? null;
    this.correctsObservationId = init.correctsObservationId ?? null;
    if (init.error !== undefined) {
      this.error = init.error;
    }
  }
}

export class BatchWriteResponseDto {
  @ApiProperty({ description: '站点 ID' })
  stationId!: string;

  @ApiProperty({ description: '回显的入站断点 token', nullable: true })
  cursor!: string | null;

  @ApiProperty({ description: '本批次后可用于续传/查询的断点 token' })
  nextCursor!: string;

  @ApiProperty({ description: '成功接受（created/corrected）的条数' })
  acceptedCount!: number;

  @ApiProperty({ description: '未写入（duplicate/conflict/broken_chain/error）的条数' })
  rejectedCount!: number;

  @ApiProperty({ description: '逐条处理结果', type: [BatchItemResultDto] })
  results!: BatchItemResultDto[];
}
