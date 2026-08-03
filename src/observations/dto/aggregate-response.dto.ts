import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ObservationResponseDto } from "./observation-response.dto";

export class AggregateResponseDto {
  @ApiProperty({ description: "站点 ID" })
  stationId!: string;

  @ApiProperty({ description: "聚合标识（回显）", nullable: true, required: false })
  aggregateId?: string | null;

  @ApiProperty({ description: "累计单位", example: "mm" })
  unit!: string;

  @ApiPropertyOptional({
    description: "采集时间窗起（含）",
    nullable: true,
    type: String,
  })
  fromCollectedAt!: Date | null;

  @ApiPropertyOptional({
    description: "采集时间窗止（含）",
    nullable: true,
    type: String,
  })
  toCollectedAt!: Date | null;

  @ApiProperty({ description: "参与累计的有效版本条数" })
  count!: number;

  @ApiProperty({
    description: "累计值（字符串保留 4 位小数精度，仅统计各链 head 有效版本）",
    example: "25.0000",
  })
  sum!: string;

  @ApiProperty({
    description: "参与累计的有效版本（按采集时间升序）",
    type: [ObservationResponseDto],
  })
  observations!: ObservationResponseDto[];
}
