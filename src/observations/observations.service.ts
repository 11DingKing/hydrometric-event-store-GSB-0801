import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ObservationType } from '@prisma/client';
import { decodeWindowCursor, encodeWindowCursor } from '../common/cursor';
import { StationsRepository } from '../stations/stations.repository';
import { IngestBatchDto, IngestObservationItemDto, ObservationTypeInput } from './dto/ingest-batch.dto';
import {
  ChainHistoryDto,
  CurrentResponseDto,
  EffectiveObservationDto,
  IngestBatchResponseDto,
  IngestItemResultDto,
  ObservationVersionDto,
  WindowResponseDto,
} from './dto/responses.dto';
import { WindowQueryDto } from './dto/window-query.dto';
import {
  ChainHeadRecord,
  IngestItemInput,
  ObservationRecord,
  ObservationsRepository,
} from './observations.repository';

function toDbType(type: ObservationTypeInput): ObservationType {
  return type === ObservationTypeInput.RAINFALL
    ? ObservationType.RAINFALL
    : ObservationType.WATER_LEVEL;
}

const DEFAULT_PAGE_LIMIT = 100;

@Injectable()
export class ObservationsService {
  private readonly logger = new Logger(ObservationsService.name);

  constructor(
    private readonly observations: ObservationsRepository,
    private readonly stations: StationsRepository,
  ) {}

  /**
   * 批量写入：逐条独立事务（非整批原子）。
   * 每条按 observationId 幂等，单条失败只影响该条；配合断点 token（batchId）可安全整批重试。
   */
  async ingestBatch(stationId: string, dto: IngestBatchDto): Promise<IngestBatchResponseDto> {
    await this.assertStation(stationId);

    const batchId = dto.batchId ?? null;
    const replay = batchId !== null ? await this.observations.registerBatch(stationId, batchId, dto.items.length) : false;

    const results: IngestItemResultDto[] = [];
    for (const item of dto.items) {
      results.push(await this.ingestItem(stationId, batchId, item));
    }

    const counts = { created: 0, corrected: 0, duplicate: 0, rejected: 0 };
    for (const r of results) {
      counts[r.status] += 1;
    }

    return {
      stationId,
      batchId,
      replay,
      processed: results.length,
      counts,
      results,
    };
  }

  private async ingestItem(
    stationId: string,
    batchId: string | null,
    item: IngestObservationItemDto,
  ): Promise<IngestItemResultDto> {
    const validationError = this.validateItem(item);
    if (validationError !== null) {
      return {
        observationId: item.observationId,
        status: 'rejected',
        code: 'VALIDATION_FAILED',
        message: validationError,
        record: null,
      };
    }

    const input: IngestItemInput = {
      stationId,
      observationId: item.observationId,
      type: toDbType(item.type),
      value: item.value,
      unit: item.unit,
      collectedAt: new Date(item.collectedAt),
      receivedAt: new Date(item.receivedAt),
      supersedesObservationId: item.supersedesObservationId ?? null,
      batchId,
    };

    try {
      const outcome = await this.observations.ingestOne(input);
      if (outcome.status === 'rejected') {
        return {
          observationId: item.observationId,
          status: 'rejected',
          code: outcome.code,
          message: outcome.message,
          record: null,
        };
      }
      return {
        observationId: item.observationId,
        status: outcome.status,
        code: null,
        message: null,
        record: outcome.record,
      };
    } catch (err) {
      // 单条意外失败（如连接中断）：只标记该条，批次其余条目继续；客户端可安全重试
      this.logger.error(
        `ingest item '${item.observationId}' failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        observationId: item.observationId,
        status: 'rejected',
        code: 'INTERNAL',
        message: 'unexpected error while ingesting this item; the batch is safe to retry',
        record: null,
      };
    }
  }

  /** 跨字段校验：类型与单位一致性 */
  private validateItem(item: IngestObservationItemDto): string | null {
    if (item.type === ObservationTypeInput.RAINFALL) {
      if (item.unit !== 'mm') {
        return `rainfall observations must use unit 'mm', got '${item.unit}'`;
      }
      if (item.value < 0) {
        return 'rainfall value must be >= 0';
      }
    } else if (item.unit !== 'm') {
      return `water_level observations must use unit 'm', got '${item.unit}'`;
    }
    return null;
  }

  /** 时间窗查询：keyset 断点分页，持续写入下不漏项、不重复 */
  async queryWindow(stationId: string, query: WindowQueryDto): Promise<WindowResponseDto> {
    await this.assertStation(stationId);

    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    if (from && to && from.getTime() >= to.getTime()) {
      throw new BadRequestException("'from' must be earlier than 'to'");
    }

    const after = query.cursor
      ? (() => {
          const c = decodeWindowCursor(query.cursor as string);
          return { collectedAt: new Date(c.collectedAt), seq: BigInt(c.seq) };
        })()
      : null;

    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const view = query.view ?? 'effective';
    const type = query.type ? toDbType(query.type as ObservationTypeInput) : null;
    const filter = { stationId, from, to, type, after, take: limit + 1 };

    if (view === 'all') {
      const rows = await this.observations.findWindowAll(filter);
      return this.toWindowPage(view, rows, limit);
    }
    const rows = await this.observations.findWindowEffective(filter);
    return this.toWindowPage(view, rows, limit);
  }

  private toWindowPage(
    view: 'effective' | 'all',
    rows: ObservationRecord[],
    limit: number,
  ): WindowResponseDto {
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeWindowCursor({ collectedAt: last.collectedAt, seq: last.seq })
        : null;
    return { view, items: page, nextCursor };
  }

  /** 某逻辑观测（链）的当前有效版本 */
  async getEffective(stationId: string, observationId: string): Promise<EffectiveObservationDto> {
    await this.assertStation(stationId);
    const record = await this.observations.findEffectiveByObservationId(stationId, observationId);
    if (!record) {
      throw new NotFoundException(`observation '${observationId}' not found on station '${stationId}'`);
    }
    return record;
  }

  /** 完整校正链历史 */
  async getHistory(stationId: string, observationId: string): Promise<ChainHistoryDto> {
    await this.assertStation(stationId);
    const history = await this.observations.findChainHistory(stationId, observationId);
    if (!history) {
      throw new NotFoundException(`observation '${observationId}' not found on station '${stationId}'`);
    }
    return {
      stationId,
      chainRootObservationId: history.chainRoot,
      currentObservationId: history.head.observationId,
      versionCount: history.head.versionCount,
      versions: history.versions,
    };
  }

  /** 当前值：每个观测类型的最新有效版本 */
  async getCurrent(stationId: string, type?: 'rainfall' | 'water_level'): Promise<CurrentResponseDto> {
    await this.assertStation(stationId);
    const types: ObservationType[] = type
      ? [toDbType(type as ObservationTypeInput)]
      : [ObservationType.RAINFALL, ObservationType.WATER_LEVEL];
    const items: ChainHeadRecord[] = [];
    for (const t of types) {
      const record = await this.observations.findCurrentByType(stationId, t);
      if (record) {
        items.push(record);
      }
    }
    return { items };
  }

  private async assertStation(stationId: string): Promise<void> {
    const station = await this.stations.findById(stationId);
    if (!station) {
      throw new NotFoundException(`station '${stationId}' not found`);
    }
  }
}
