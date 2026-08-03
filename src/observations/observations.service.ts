import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { StationsService } from "../stations/stations.service";
import { ObservationsRepository } from "./observations.repository";
import { BatchRequestsRepository } from "./batch-requests.repository";
import { BatchWriteObservationsDto } from "./dto/batch-write-observations.dto";
import {
  BatchItemResultDto,
  BatchWriteResponseDto,
  CurrentHeadDto,
} from "./dto/batch-write-response.dto";
import {
  ObservationHistoryResponseDto,
  ObservationPageResponseDto,
} from "./dto/observation-page-response.dto";
import { ObservationResponseDto } from "./dto/observation-response.dto";
import { QueryObservationsDto } from "./dto/query-observations.dto";
import { AggregateObservationsDto } from "./dto/aggregate-observations.dto";
import { AggregateResponseDto } from "./dto/aggregate-response.dto";
import { BatchIdConflictCode, WriteItemStatus } from "./observations.constants";
import { decodeCursor, encodeCursor, tryDecodeCursor } from "../common/cursor";
import { canonicalPayloadHash } from "../common/hash";

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;
const REPLAY_POLL_INTERVAL_MS = 20;
const REPLAY_TIMEOUT_MS = 15000;

@Injectable()
export class ObservationsService {
  constructor(
    private readonly repository: ObservationsRepository,
    private readonly batchRequestsRepository: BatchRequestsRepository,
    private readonly stationsService: StationsService,
  ) {}

  async batchWrite(
    dto: BatchWriteObservationsDto,
  ): Promise<BatchWriteResponseDto> {
    const stationExists = await this.stationsService.exists(dto.stationId);
    if (!stationExists) {
      throw new NotFoundException(`Station '${dto.stationId}' not found`);
    }

    try {
      tryDecodeCursor(dto.cursor);
    } catch {
      throw new BadRequestException("Invalid breakpoint token");
    }

    if (dto.batchId !== undefined) {
      return this.batchWriteIdempotent(dto);
    }
    return this.processAndRespond(dto, false);
  }

  private async batchWriteIdempotent(
    dto: BatchWriteObservationsDto,
  ): Promise<BatchWriteResponseDto> {
    const stationId = dto.stationId;
    const batchId = dto.batchId as string;
    const payloadHash = canonicalPayloadHash({
      items: dto.items,
    });

    const claim = await this.batchRequestsRepository.claim(
      stationId,
      batchId,
      payloadHash,
    );

    if (claim === "exists") {
      const existing = await this.batchRequestsRepository.find(
        stationId,
        batchId,
      );
      if (existing === null) {
        return this.retryClaim(dto, payloadHash);
      }
      if (existing.payloadHash !== payloadHash) {
        throw new ConflictException({
          code: BatchIdConflictCode,
          message: `Batch '${batchId}' was already submitted with a different payload`,
          batchId,
        });
      }
      if (existing.status === "COMPLETED" && existing.result !== null) {
        return { ...existing.result, replayed: true, batchId };
      }
      return this.waitForReplay(stationId, batchId, payloadHash);
    }

    const result = await this.processAndRespond(dto, false);
    await this.batchRequestsRepository.complete(
      stationId,
      batchId,
      result,
      result.acceptedCount,
      result.rejectedCount,
    );
    return { ...result, batchId };
  }

  private async retryClaim(
    dto: BatchWriteObservationsDto,
    payloadHash: string,
  ): Promise<BatchWriteResponseDto> {
    const claim = await this.batchRequestsRepository.claim(
      dto.stationId,
      dto.batchId as string,
      payloadHash,
    );
    if (claim === "exists") {
      return this.waitForReplay(
        dto.stationId,
        dto.batchId as string,
        payloadHash,
      );
    }
    const result = await this.processAndRespond(dto, false);
    await this.batchRequestsRepository.complete(
      dto.stationId,
      dto.batchId as string,
      result,
      result.acceptedCount,
      result.rejectedCount,
    );
    return { ...result, batchId: dto.batchId as string };
  }

  private async waitForReplay(
    stationId: string,
    batchId: string,
    payloadHash: string,
  ): Promise<BatchWriteResponseDto> {
    const deadline = Date.now() + REPLAY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, REPLAY_POLL_INTERVAL_MS),
      );
      const existing = await this.batchRequestsRepository.find(
        stationId,
        batchId,
      );
      if (existing === null) {
        continue;
      }
      if (existing.payloadHash !== payloadHash) {
        throw new ConflictException({
          code: BatchIdConflictCode,
          message: `Batch '${batchId}' was already submitted with a different payload`,
          batchId,
        });
      }
      if (existing.status === "COMPLETED" && existing.result !== null) {
        return { ...existing.result, replayed: true, batchId };
      }
    }
    throw new ServiceUnavailableException({
      code: "BATCH_IN_PROGRESS",
      message: `Batch '${batchId}' is still being processed by another request`,
      batchId,
    });
  }

  private async processAndRespond(
    dto: BatchWriteObservationsDto,
    replayed: boolean,
  ): Promise<BatchWriteResponseDto> {
    const incomingSeq = tryDecodeCursor(dto.cursor) ?? 0n;

    const results: BatchItemResultDto[] = [];
    let acceptedCount = 0;
    let rejectedCount = 0;
    let maxAcceptedSeq = incomingSeq;

    for (const item of dto.items) {
      const collectedAt = new Date(item.collectedAt);
      const receivedAt = new Date(item.receivedAt);
      if (
        Number.isNaN(collectedAt.getTime()) ||
        Number.isNaN(receivedAt.getTime())
      ) {
        rejectedCount++;
        results.push(
          new BatchItemResultDto({
            observationId: item.observationId,
            status: WriteItemStatus.Error,
            error: "Invalid timestamp",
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
        expectedHeadObservationId: item.expectedHeadObservationId,
      });

      switch (result.status) {
        case "created":
        case "corrected": {
          acceptedCount++;
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: result.status,
              version: result.record.version,
              correctsObservationId:
                result.record.corrects?.observationId ?? null,
            }),
          );
          if (result.record.seq > maxAcceptedSeq) {
            maxAcceptedSeq = result.record.seq;
          }
          break;
        }
        case "duplicate": {
          rejectedCount++;
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: WriteItemStatus.Duplicate,
            }),
          );
          break;
        }
        case "stale_chain_head": {
          rejectedCount++;
          const currentHead: CurrentHeadDto = {
            observationId: result.currentHead.observationId,
            version: result.currentHead.version,
            value: result.currentHead.value,
            unit: result.currentHead.unit,
          };
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: WriteItemStatus.StaleChainHead,
              currentHead,
              error:
                "Expected chain head does not match the current head; retry against the returned currentHead",
            }),
          );
          break;
        }
        case "broken_chain": {
          rejectedCount++;
          results.push(
            new BatchItemResultDto({
              observationId: item.observationId,
              status: WriteItemStatus.BrokenChain,
              error: `Correction target '${item.correctsObservationId ?? ""}' does not exist`,
            }),
          );
          break;
        }
        case "error": {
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
      batchId: dto.batchId ?? null,
      replayed,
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

    const fromCollectedAt =
      dto.fromCollectedAt !== undefined
        ? new Date(dto.fromCollectedAt)
        : undefined;
    const toCollectedAt =
      dto.toCollectedAt !== undefined ? new Date(dto.toCollectedAt) : undefined;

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
    const nextCursor =
      last !== undefined && (hasMore || page.length > 0)
        ? encodeCursor(last.seq)
        : null;

    return {
      items: page.map((record) => ObservationResponseDto.fromPrisma(record)),
      nextCursor,
      hasMore,
    };
  }

  async findHistory(
    stationId: string,
    observationId: string,
  ): Promise<ObservationHistoryResponseDto> {
    const history = await this.repository.findHistory(stationId, observationId);
    if (!history) {
      throw new NotFoundException(
        `Observation '${observationId}' not found at station '${stationId}'`,
      );
    }
    return {
      rootObservationId: history.rootObservationId,
      count: history.versions.length,
      versions: history.versions.map((record) =>
        ObservationResponseDto.fromPrisma(record),
      ),
    };
  }

  async findCurrent(
    stationId: string,
    unit?: string,
  ): Promise<ObservationResponseDto[]> {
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

  async aggregate(
    dto: AggregateObservationsDto,
  ): Promise<AggregateResponseDto> {
    const stationExists = await this.stationsService.exists(dto.stationId);
    if (!stationExists) {
      throw new NotFoundException(`Station '${dto.stationId}' not found`);
    }

    const fromCollectedAt =
      dto.fromCollectedAt !== undefined
        ? new Date(dto.fromCollectedAt)
        : undefined;
    const toCollectedAt =
      dto.toCollectedAt !== undefined ? new Date(dto.toCollectedAt) : undefined;

    if (
      (fromCollectedAt !== undefined &&
        Number.isNaN(fromCollectedAt.getTime())) ||
      (toCollectedAt !== undefined && Number.isNaN(toCollectedAt.getTime()))
    ) {
      throw new BadRequestException("Invalid collectedAt timestamp");
    }

    const unit = dto.unit ?? "mm";
    const { observations, sum } = await this.repository.aggregateHeads({
      stationId: dto.stationId,
      unit,
      fromCollectedAt,
      toCollectedAt,
    });

    return {
      stationId: dto.stationId,
      aggregateId: dto.aggregateId ?? null,
      unit,
      fromCollectedAt: fromCollectedAt ?? null,
      toCollectedAt: toCollectedAt ?? null,
      count: observations.length,
      sum: sum.toFixed(4),
      observations: observations.map((record) =>
        ObservationResponseDto.fromPrisma(record),
      ),
    };
  }
}
