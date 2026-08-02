import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from "@nestjs/swagger";
import { ObservationsService } from "./observations.service";
import { BatchWriteObservationsDto } from "./dto/batch-write-observations.dto";
import { BatchWriteResponseDto } from "./dto/batch-write-response.dto";
import { QueryObservationsDto } from "./dto/query-observations.dto";
import {
  ObservationHistoryResponseDto,
  ObservationPageResponseDto,
} from "./dto/observation-page-response.dto";
import { ObservationResponseDto } from "./dto/observation-response.dto";
import { AggregateObservationsDto } from "./dto/aggregate-observations.dto";
import { AggregateResponseDto } from "./dto/aggregate-response.dto";

@ApiTags("observations")
@Controller({ path: "observations", version: "1" })
export class ObservationsController {
  constructor(private readonly service: ObservationsService) {}

  @Post("batch")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "批量写入观测数据",
    description:
      "逐条原子写入，返回逐条结果。重复 observationId 幂等忽略；更正必须指向当前链头，形成线性校正链；并发更正落败或预期链头过期返回 stale_chain_head 并回传当前链头。",
  })
  @ApiResponse({ status: HttpStatus.OK, type: BatchWriteResponseDto })
  async batchWrite(
    @Body() dto: BatchWriteObservationsDto,
  ): Promise<BatchWriteResponseDto> {
    return this.service.batchWrite(dto);
  }

  @Get()
  @ApiOperation({
    summary: "时间窗分页查询",
    description:
      "按采集时间窗过滤，基于入库序列号(seq)的 keyset 分页。默认仅返回每条逻辑观测的最新有效版本；includeHistory=true 返回全部版本。",
  })
  @ApiResponse({ status: HttpStatus.OK, type: ObservationPageResponseDto })
  async query(
    @Query() dto: QueryObservationsDto,
  ): Promise<ObservationPageResponseDto> {
    return this.service.query(dto);
  }

  @Get("current")
  @ApiOperation({
    summary: "当前值查询",
    description: "返回站点每个单位(如 mm / m)的最新有效版本（校正链的链头）。",
  })
  @ApiQuery({ name: "stationId", required: true, description: "站点 ID" })
  @ApiQuery({ name: "unit", required: false, description: "可选单位过滤" })
  @ApiResponse({ status: HttpStatus.OK, type: [ObservationResponseDto] })
  async current(
    @Query("stationId") stationId: string,
    @Query("unit") unit?: string,
  ): Promise<ObservationResponseDto[]> {
    if (!stationId) {
      throw new BadRequestException("stationId is required");
    }
    return this.service.findCurrent(stationId, unit);
  }

  @Get("aggregate")
  @ApiOperation({
    summary: "累计雨量查询（按采集时间）",
    description:
      "按采集时间窗汇总指定单位(默认 mm)的累计值。仅统计各校正链的当前有效版本(head)，已被更正的旧版本不重复累计；迟到数据只要采集时间落在窗口内即计入。",
  })
  @ApiResponse({ status: HttpStatus.OK, type: AggregateResponseDto })
  async aggregate(
    @Query() dto: AggregateObservationsDto,
  ): Promise<AggregateResponseDto> {
    return this.service.aggregate(dto);
  }

  @Get(":observationId/history")
  @ApiOperation({
    summary: "完整历史查询",
    description: "返回指定观测所在校正链的全部版本，按版本号从旧到新排列。",
  })
  @ApiQuery({ name: "stationId", required: true, description: "站点 ID" })
  @ApiResponse({ status: HttpStatus.OK, type: ObservationHistoryResponseDto })
  async history(
    @Param("observationId") observationId: string,
    @Query("stationId") stationId: string,
  ): Promise<ObservationHistoryResponseDto> {
    if (!stationId) {
      throw new BadRequestException("stationId is required");
    }
    return this.service.findHistory(stationId, observationId);
  }
}
