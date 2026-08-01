import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ObservationsService } from './observations.service';
import { IngestBatchDto } from './dto/ingest-batch.dto';
import { IngestBatchResult } from './dto/ingest-result.dto';
import { TimeWindowQueryDto } from './dto/query.dto';
import {
  RainfallAggregateQueryDto,
  RainfallAggregateResult,
} from './dto/rainfall-aggregate.dto';
import {
  ObservationEntity,
  ObservationPage,
} from './entities/observation.entity';

@ApiTags('observations')
@Controller('stations/:stationId/observations')
export class ObservationsController {
  constructor(private readonly service: ObservationsService) {}

  @Post('batch')
  @ApiCreatedResponse({ type: IngestBatchResult })
  ingest(
    @Param('stationId') stationId: string,
    @Body() dto: IngestBatchDto,
  ): Promise<IngestBatchResult> {
    return this.service.ingest(stationId, dto);
  }

  @Get('rainfall/cumulative')
  @ApiOkResponse({ type: RainfallAggregateResult })
  cumulativeRainfall(
    @Param('stationId') stationId: string,
    @Query() query: RainfallAggregateQueryDto,
  ): Promise<RainfallAggregateResult> {
    // aggregate-0801-01: cumulative rainfall by collection time over valid tips.
    return this.service.cumulativeRainfall(stationId, 'aggregate-0801-01', query);
  }

  @Get()
  @ApiOkResponse({ type: ObservationPage })
  query(
    @Param('stationId') stationId: string,
    @Query() query: TimeWindowQueryDto,
  ): Promise<ObservationPage> {
    return this.service.queryWindow(stationId, query);
  }

  @Get(':observationId/current')
  @ApiOkResponse({ type: ObservationEntity })
  current(
    @Param('stationId') stationId: string,
    @Param('observationId') observationId: string,
  ): Promise<ObservationEntity> {
    return this.service.currentValue(stationId, observationId);
  }

  @Get(':observationId/history')
  @ApiOkResponse({ type: ObservationEntity, isArray: true })
  history(
    @Param('stationId') stationId: string,
    @Param('observationId') observationId: string,
  ): Promise<ObservationEntity[]> {
    return this.service.history(stationId, observationId);
  }
}
