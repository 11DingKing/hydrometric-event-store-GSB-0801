import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { StationsService } from '../stations/stations.service';
import { ObservationsRepository } from './observations.repository';
import { BatchWriteObservationsDto } from './dto/batch-write-observations.dto';
import { BatchItemResultDto, BatchWriteResponseDto } from './dto/batch-write-response.dto';
import {
  ObservationHistoryResponseDto,
  ObservationPageResponseDto,
} from './dto/observation-page-response.dto';
import { ObservationResponseDto } from './dto/observation-response.dto';
import { QueryObservationsDto } from './dto/query-observations.dto';
import { WriteItemStatus } from './observations.constants';
import { decodeCursor, encodeCursor, tryDecodeCursor } from '../common/cursor';

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;

@Injectable()
export class ObservationsService {
  constructor(
    private readonly repository: ObservationsRepository,
    private readonly stationsService: StationsService,
  ) {}

  async batchWrite(dto: BatchWriteObservationsDto): Promise<BatchWriteResponseDto> {
    const stationExists = await this.stationsService.exists(dto.stationId);
    if (!stationExists) {
      throw new NotFoundException(`Station '${dto.stationId}' not found`);
    }

    let incomingSeq: bigint;
    try {
      incomingSeq = tryDecodeCursor(dto.cursor) ?? 0n;
    } catch {
      throw new BadRequestException('Invalid breakpoint token');
    }

    const results: BatchItemResultDto[] = [];
    let acceptedCount = 0;
    let rejectedCount = 0;
    let maxAcceptedSeq = incomingSeq;

    for (const item of dto.items) {
      const collectedAt = new Date(item.collectedAt);
      const receivedAt = new Date(item.receivedAt);
      if (Number.isNaN(collectedAt.getTime()) || Number.isNaN(receivedAt.getTime())) {
        rejectedCount++;
        results.push(
          new BatchItemResultDto({
            observationId: item.observationId,
            status: WriteItemStatus.Error,
            error: 'Invalid timestamp',
          }),
        );
        continue;
      }

      const result = await this.repository.writeOne(dto.stationId, {
        observationId: item.observationId,
        collectedAt,
        receivedAt,
        value: item.value,
        unit: item.unit,
        correctsObservationId: item.correctsObservationId,
      });

      switch (result.status) {
        case 'created':
        case 'corrected': {
          acceptedCount++;
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: result.status,
              version: result.record.version,
              correctsObservationId: result.record.corrects?.observationId ?? null,
            }),
          );
          if (result.record.seq > maxAcceptedSeq) {
            maxAcceptedSeq = result.record.seq;
          }
          break;
        }
        case 'duplicate': {
          rejectedCount++;
          results.push(
            new BatchItemResultDto({ observationId: item.observationId, status: WriteItemStatus.Duplicate }),
          );
          break;
        }
        case 'conflict': {
          rejectedCount++;
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: WriteItemStatus.Conflict,
              error: 'Target observation has already been corrected by another version; retry against the current head',
            }),
          );
          break;
        }
        case 'broken_chain': {
          rejectedCount++;
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: WriteItemStatus.BrokenChain,
              error: `Correction target '${item.correctsObservationId ?? ''}' does not exist`,
            }),
          );
          break;
        }
        case 'error': {
          rejectedCount++;
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: WriteItemStatus.Error,
              error: result.error,
            }),
          );
          break;
        }
      }
    }

    const nextCursor = encodeCursor(maxAcceptedSeq);

    return {
      stationId: dto.stationId,
      cursor: dto.cursor ?? null,
      nextCursor,
      acceptedCount,
      rejectedCount,
      results,
    };
  }

  async query(dto: QueryObservationsDto): Promise<ObservationPageResponseDto> {
    const limit = Math.min(dto.limit ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const afterSeq = dto.cursor !== undefined ? decodeCursor(dto.cursor) : 0n;

    const fromCollectedAt = dto.fromCollectedAt !== undefined ? new Date(dto.fromCollectedAt) : undefined;
    const toCollectedAt = dto.toCollectedAt !== undefined ? new Date(dto.toCollectedAt) : undefined;

    const records = await this.repository.findPage({
      stationId: dto.stationId,
      fromCollectedAt,
      toCollectedAt,
      unit: dto.unit,
      afterSeq,
      take: limit + 1,
      includeHistory: dto.includeHistory ?? false,
    });

    const hasMore = records.length > limit;
    const page = hasMore ? records.slice(0, limit) : records;
    const last = page[page.length - 1];
    const nextCursor = last !== undefined && (hasMore || page.length > 0) ? encodeCursor(last.seq) : null;

    return {
      items: page.map((record) => ObservationResponseDto.fromPrisma(record)),
      nextCursor,
      hasMore,
    };
  }

  async findHistory(stationId: string, observationId: string): Promise<ObservationHistoryResponseDto> {
    const history = await this.repository.findHistory(stationId, observationId);
    if (!history) {
      throw new NotFoundException(`Observation '${observationId}' not found at station '${stationId}'`);
    }
    return {
      rootObservationId: history.rootObservationId,
      count: history.versions.length,
      versions: history.versions.map((record) => ObservationResponseDto.fromPrisma(record)),
    };
  }

  async findCurrent(stationId: string, unit?: string): Promise<ObservationResponseDto[]> {
    const stationExists = await this.stationsService.exists(stationId);
    if (!stationExists) {
      throw new NotFoundException(`Station '${stationId}' not found`);
    }
    const heads = await this.repository.findLatestHeads(stationId, unit);
    const latestByUnit = new Map<string, ObservationResponseDto>();
    for (const head of heads) {
      if (!latestByUnit.has(head.unit)) {
        latestByUnit.set(head.unit, ObservationResponseDto.fromPrisma(head));
      }
    }
    return Array.from(latestByUnit.values());
  }
}
