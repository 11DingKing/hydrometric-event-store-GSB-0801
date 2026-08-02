import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export class AggregateObservationsDto {
  @ApiProperty({ description: "站点 ID", example: "station-cd-17" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  stationId!: string;

  @ApiPropertyOptional({
    description: "累计单位，默认 mm（雨量）",
    default: "mm",
    example: "mm",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(16)
  unit?: string;

  @ApiPropertyOptional({
    description: "采集时间窗起（含，ISO 8601），按采集时间而非接收时间统计",
    example: "2026-08-01T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  fromCollectedAt?: string;

  @ApiPropertyOptional({
    description: "采集时间窗止（含，ISO 8601）",
    example: "2026-08-02T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  toCollectedAt?: string;

  @ApiPropertyOptional({
    description: "聚合标识，仅用于回显（如 aggregate-0801-01）",
    example: "aggregate-0801-01",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  aggregateId?: string;
}
