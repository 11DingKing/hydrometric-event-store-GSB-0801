import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { BatchWriteDto } from './dto/batch-write.dto';
import { AggregateRainfallQueryDto } from './dto/aggregate-query.dto';
import { ListObservationsQueryDto } from './dto/list-observations.dto';
import {
  BatchWriteResultDto,
  ObservationDto,
  PaginatedObservationsDto,
  RainfallAggregateDto,
} from './dto/observation-response.dto';
import { ObservationService } from './observation.service';

@ApiTags('observations')
@Controller('stations/:stationId/observations')
export class ObservationController {
  constructor(
    private readonly service: ObservationService,
    private readonly config: ConfigService,
  ) {}

  @Post('batch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Atomically ingest a batch of observations/corrections',
    description:
      'All-or-nothing: any invalid record (broken chain, conflicting duplicate, bad payload) rolls back the entire batch. Retransmissions of identical records are idempotently skipped.',
  })
  @ApiResponse({ status: 200, type: BatchWriteResultDto })
  @ApiResponse({ status: 400, description: 'Invalid batch (broken chain / conflicting duplicate / cycle)' })
  @ApiResponse({ status: 404, description: 'Station not found' })
  batchWrite(
    @Param('stationId') stationId: string,
    @Body() dto: BatchWriteDto,
  ): Promise<BatchWriteResultDto> {
    return this.service.batchWrite(stationId, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'List latest valid observations (time window, keyset pagination)',
    description:
      'Returns one entry per logical observation (the latest chain version). Use the returned nextToken for lossless incremental reads under concurrent writes.',
  })
  @ApiResponse({ status: 200, type: PaginatedObservationsDto })
  list(
    @Param('stationId') stationId: string,
    @Query() query: ListObservationsQueryDto,
  ): Promise<PaginatedObservationsDto> {
    const limit = query.limit ?? this.config.get<number>('PAGE_SIZE', 100);
    return this.service.list(stationId, {
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      token: query.token,
      limit,
      includeHistory: query.includeHistory,
    });
  }

  @Get('current')
  @ApiOperation({ summary: 'Get the single current (most recent) valid observation for a station' })
  @ApiResponse({ status: 200, type: ObservationDto })
  @ApiResponse({ status: 404, description: 'No observations' })
  async current(@Param('stationId') stationId: string): Promise<ObservationDto> {
    const value = await this.service.currentValue(stationId);
    if (!value) {
      throw new NotFoundException('No observations found for station');
    }
    return value;
  }

  @Get('aggregate/rainfall')
  @ApiOperation({
    summary: 'Cumulative rainfall over a collection-time window (latest valid versions only)',
    description:
      'Sums the latest valid version of every rainfall chain whose ORIGINAL collectedAt falls within [from, to]. Water-level observations and superseded versions are excluded; corrections do not change window membership. The aggregateId query parameter is echoed back for correlation.',
  })
  @ApiResponse({ status: 200, type: RainfallAggregateDto })
  @ApiResponse({ status: 404, description: 'Station not found' })
  aggregate(
    @Param('stationId') stationId: string,
    @Query() query: AggregateRainfallQueryDto,
  ): Promise<RainfallAggregateDto> {
    return this.service.aggregateRainfall(stationId, {
      aggregateId: query.aggregateId ?? 'aggregate',
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
    });
  }

  @Get(':obsId/history')
  @ApiOperation({ summary: 'Get the full correction-chain history of one logical observation' })
  @ApiParam({ name: 'obsId', description: 'Any obsId belonging to the chain (usually the original)' })
  @ApiResponse({ status: 200, type: ObservationDto })
  history(
    @Param('stationId') stationId: string,
    @Param('obsId') obsId: string,
  ): Promise<ObservationDto> {
    return this.service.history(stationId, obsId);
  }
}
