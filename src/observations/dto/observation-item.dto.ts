import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from "class-validator";

const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;

export class ObservationItemDto {
  @ApiProperty({ description: "观测业务 ID", example: "o-001" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  observationId!: string;

  @ApiProperty({
    description: "采集时间 (ISO 8601，设备观测发生时间，独立于接收时间)",
    example: "2026-08-01T08:00:00.000Z",
  })
  @IsISO8601({ strict: true })
  collectedAt!: string;

  @ApiProperty({
    description:
      "接收时间 (ISO 8601，服务端/网关收到该数据的时间，独立于采集时间)",
    example: "2026-08-01T08:05:12.000Z",
  })
  @IsISO8601({ strict: true })
  receivedAt!: string;

  @ApiProperty({
    description: "观测值。建议用字符串以保证小数精度；也接受数字。",
    oneOf: [{ type: "string" }, { type: "number" }],
    example: "4.82",
  })
  @Transform(({ value }: { value: unknown }): unknown => {
    if (typeof value === "number") {
      return String(value);
    }
    return value;
  })
  @Matches(DECIMAL_PATTERN, { message: "value must be a decimal number" })
  value!: string;

  @ApiProperty({ description: "单位，例如 mm(雨量) / m(水位)", example: "m" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(16)
  unit!: string;

  @ApiPropertyOptional({
    description:
      "被更正的前一版本观测 ID；填写则本记录作为该观测的下一校正版本",
    example: "o-002",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  correctsObservationId?: string;

  @ApiPropertyOptional({
    description:
      "乐观并发：提交方认为当前校正链的链头观测 ID。仅更正(correctsObservationId)时生效；若与实际链头不一致则返回 stale_chain_head 并回传当前链头。",
    example: "o-003",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  expectedHeadObservationId?: string;
}
