import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { WriteItemStatus } from "../observations.constants";

export class CurrentHeadDto {
  @ApiProperty({ description: "当前链头观测业务 ID", example: "o-003" })
  observationId!: string;

  @ApiProperty({ description: "当前链头版本号", example: 2 })
  version!: number;

  @ApiProperty({ description: "当前链头观测值", example: "4.7900" })
  value!: string;

  @ApiProperty({ description: "单位", example: "m" })
  unit!: string;
}

export class BatchItemResultDto {
  @ApiProperty({ description: "观测业务 ID", example: "o-003" })
  observationId!: string;

  @ApiProperty({
    description:
      "处理结果：created=新建观测链；duplicate=重复数据已幂等忽略；corrected=作为新版本追加到校正链；stale_chain_head=预期链头已过期/并发更正冲突，并回传当前链头；broken_chain=引用的前一版本不存在；error=其他错误",
    enum: WriteItemStatus,
    example: "corrected",
  })
  status!: WriteItemStatus;

  @ApiProperty({
    description: "写入后的校正链版本号；失败时为 null",
    nullable: true,
    example: 2,
  })
  version!: number | null;

  @ApiProperty({
    description: "被更正的前一版本观测业务 ID；仅 corrected 有值",
    nullable: true,
    example: "o-002",
  })
  correctsObservationId!: string | null;

  @ApiPropertyOptional({
    description: "当 status=stale_chain_head 时回传的当前链头信息",
    type: CurrentHeadDto,
    nullable: true,
  })
  currentHead?: CurrentHeadDto | null;

  @ApiProperty({
    description: "错误信息（如有）",
    nullable: true,
    required: false,
  })
  error?: string;

  constructor(init: {
    observationId: string;
    status: WriteItemStatus;
    version?: number | null;
    correctsObservationId?: string | null;
    currentHead?: CurrentHeadDto | null;
    error?: string;
  }) {
    this.observationId = init.observationId;
    this.status = init.status;
    this.version = init.version ?? null;
    this.correctsObservationId = init.correctsObservationId ?? null;
    this.currentHead = init.currentHead ?? null;
    if (init.error !== undefined) {
      this.error = init.error;
    }
  }
}

export class BatchWriteResponseDto {
  @ApiProperty({ description: "站点 ID" })
  stationId!: string;

  @ApiPropertyOptional({
    description: "回显的批次幂等 token；未提供时为 null",
    nullable: true,
  })
  batchId?: string | null;

  @ApiProperty({ description: "是否为首次处理后的回放结果（相同 batchId+载荷）" })
  replayed!: boolean;

  @ApiProperty({ description: "回显的入站断点 token", nullable: true })
  cursor!: string | null;

  @ApiProperty({ description: "本批次后可用于续传/查询的断点 token" })
  nextCursor!: string;

  @ApiProperty({ description: "成功接受（created/corrected）的条数" })
  acceptedCount!: number;

  @ApiProperty({
    description:
      "未写入（duplicate/stale_chain_head/broken_chain/error）的条数",
  })
  rejectedCount!: number;

  @ApiProperty({ description: "逐条处理结果", type: [BatchItemResultDto] })
  results!: BatchItemResultDto[];
}
