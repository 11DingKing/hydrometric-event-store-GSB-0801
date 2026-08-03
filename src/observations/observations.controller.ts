import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IngestBatchDto } from './dto/ingest-batch.dto';
import {
  ChainHistoryDto,
  CurrentResponseDto,
  EffectiveObservationDto,
  IngestBatchResponseDto,
  WindowResponseDto,
} from './dto/responses.dto';
import { WindowQueryDto } from './dto/window-query.dto';
import { ObservationsService } from './observations.service';

@ApiTags('observations')
@Controller('stations/:stationId')
export class ObservationsController {
  constructor(private readonly observations: ObservationsService) {}

  @Post('ingest')
  @HttpCode(200)
  @ApiOperation({
    summary: '批量写入观测（补传）',
    description:
      '逐条独立事务（非整批原子）：每条按 observationId 幂等去重；断链引用、载荷冲突等仅使该条 rejected。' +
      '更正可携带 expectedHeadObservationId 做乐观并发：链头已推进时该条返回 STALE_CHAIN_HEAD 及当前链头。' +
      'batchId 为断点 token：同载荷重投回放首次结果，异载荷返回 409 BATCH_TOKEN_CONFLICT。',
  })
  @ApiResponse({ status: 200, type: IngestBatchResponseDto })
  @ApiResponse({ status: 404, description: '站点不存在' })
  @ApiResponse({ status: 409, description: 'BATCH_TOKEN_CONFLICT：同一 batchId 携带不同载荷' })
  ingest(
    @Param('stationId') stationId: string,
    @Body() dto: IngestBatchDto,
  ): Promise<IngestBatchResponseDto> {
    return this.observations.ingestBatch(stationId, dto);
  }

  @Get('observations')
  @ApiOperation({
    summary: '时间窗查询（keyset 断点分页）',
    description:
      '按采集时间 collectedAt 的半开区间 [from, to)。默认 view=effective 仅返回每条链的最新有效版本；' +
      'view=all 返回完整历史。使用 nextCursor 作为断点 token 翻页，持续写入下不漏项、不重复。',
  })
  @ApiResponse({ status: 200, type: WindowResponseDto })
  queryWindow(
    @Param('stationId') stationId: string,
    @Query() query: WindowQueryDto,
  ): Promise<WindowResponseDto> {
    return this.observations.queryWindow(stationId, query);
  }

  @Get('observations/:observationId')
  @ApiOperation({ summary: '某逻辑观测（校正链）的当前有效版本' })
  @ApiResponse({ status: 200, type: EffectiveObservationDto })
  @ApiResponse({ status: 404, description: '观测不存在' })
  getEffective(
    @Param('stationId') stationId: string,
    @Param('observationId') observationId: string,
  ): Promise<EffectiveObservationDto> {
    return this.observations.getEffective(stationId, observationId);
  }

  @Get('observations/:observationId/history')
  @ApiOperation({ summary: '完整校正链历史（含被更正的旧版本）' })
  @ApiResponse({ status: 200, type: ChainHistoryDto })
  @ApiResponse({ status: 404, description: '观测不存在' })
  getHistory(
    @Param('stationId') stationId: string,
    @Param('observationId') observationId: string,
  ): Promise<ChainHistoryDto> {
    return this.observations.getHistory(stationId, observationId);
  }

  @Get('current')
  @ApiOperation({
    summary: '站点当前值',
    description: '每个观测类型的最新有效版本（按 collectedAt 最新）；可用 ?type= 过滤单个类型。',
  })
  @ApiResponse({ status: 200, type: CurrentResponseDto })
  getCurrent(
    @Param('stationId') stationId: string,
    @Query('type') type?: 'rainfall' | 'water_level',
  ): Promise<CurrentResponseDto> {
    return this.observations.getCurrent(stationId, type);
  }
}
