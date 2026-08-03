import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ObservationItemDto } from "./observation-item.dto";

export class BatchWriteObservationsDto {
  @ApiProperty({ description: "站点 ID", example: "station-cd-17" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  stationId!: string;

  @ApiPropertyOptional({
    description:
      "批次幂等 token。相同 (stationId, batchId) 且载荷一致时回放首次结果；载荷不一致返回 BATCH_ID_CONFLICT。",
    example: "batch-20260801-003",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  batchId?: string;

  @ApiProperty({ description: "本批次观测条目", type: [ObservationItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ObservationItemDto)
  items!: ObservationItemDto[];

  @ApiPropertyOptional({
    description:
      "断点 token：上一批次返回的 nextCursor，用于断点续传。服务端幂等处理重复数据。",
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}
