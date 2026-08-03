import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ObservationsRepository } from '../observations/observations.repository';
import { StationsRepository } from '../stations/stations.repository';
import { findAggregateDefinition } from './aggregates.registry';
import { AggregatePointDto, AggregateQueryDto, CumulativeRainfallResponseDto } from './dto/aggregate.dto';

/** 值域为 DECIMAL(14,4)：按 4 位小数定点累加，避免浮点误差 */
function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

@Injectable()
export class AggregatesService {
  constructor(
    private readonly observations: ObservationsRepository,
    private readonly stations: StationsRepository,
  ) {}

  /**
   * aggregate-0801-01：按采集时间累计雨量。
   * 数据只来自各链有效版本（链头投影）的单语句快照：
   * - 被更正的旧版本不参与（链头已指向新值）→ 不重复累计；
   * - 批次重放不产生新数据 → 累计不变；
   * - 迟到数据按 collectedAt 排序进入序列 → 不会被跳过。
   */
  async getCumulativeRainfall(
    stationId: string,
    aggregateId: string,
    query: AggregateQueryDto,
  ): Promise<CumulativeRainfallResponseDto> {
    const station = await this.stations.findById(stationId);
    if (!station) {
      throw new NotFoundException(`station '${stationId}' not found`);
    }
    const definition = findAggregateDefinition(aggregateId);
    if (!definition) {
      throw new NotFoundException({
        code: 'AGGREGATE_NOT_FOUND',
        message: `aggregate '${aggregateId}' is not registered`,
      });
    }

    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    if (from && to && from.getTime() >= to.getTime()) {
      throw new BadRequestException("'from' must be earlier than 'to'");
    }

    const heads = await this.observations.findEffectiveRainfallWindow(stationId, from, to);

    let cumulative = 0;
    const points: AggregatePointDto[] = heads.map((h) => {
      cumulative = round4(cumulative + h.value);
      return {
        collectedAt: h.collectedAt,
        observationId: h.observationId,
        value: h.value,
        cumulative,
      };
    });

    return {
      aggregateId,
      stationId,
      kind: definition.kind,
      unit: 'mm',
      from: query.from ?? null,
      to: query.to ?? null,
      source: 'effective',
      total: cumulative,
      pointCount: points.length,
      points,
      generatedAt: new Date().toISOString(),
    };
  }
}
