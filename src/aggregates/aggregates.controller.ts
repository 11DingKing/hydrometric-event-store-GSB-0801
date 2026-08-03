import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AggregatesService } from './aggregates.service';
import { AggregateQueryDto, CumulativeRainfallResponseDto } from './dto/aggregate.dto';

@ApiTags('aggregates')
@Controller('stations/:stationId/aggregates')
export class AggregatesController {
  constructor(private readonly aggregates: AggregatesService) {}

  @Get(':aggregateId')
  @ApiOperation({
    summary: '命名聚合查询（aggregate-0801-01：按采集时间累计雨量）',
    description:
      '累计值只使用各链有效版本（链头投影）的单语句快照：被更正版本、重复/重放批次不参与累计；' +
      '迟到数据按采集时间进入累计序列，不会被跳过。',
  })
  @ApiResponse({ status: 200, type: CumulativeRainfallResponseDto })
  @ApiResponse({ status: 404, description: '站点不存在或 aggregateId 未注册（AGGREGATE_NOT_FOUND）' })
  getAggregate(
    @Param('stationId') stationId: string,
    @Param('aggregateId') aggregateId: string,
    @Query() query: AggregateQueryDto,
  ): Promise<CumulativeRainfallResponseDto> {
    return this.aggregates.getCumulativeRainfall(stationId, aggregateId, query);
  }
}
