import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { MeasurementType, Observation, Prisma } from '@prisma/client';
import {
  CorrectionTargetUnavailableError,
  ObservationsRepository,
  PersistObservationInput,
  PRISMA_SERIALIZATION_FAILURE,
  PRISMA_UNIQUE_VIOLATION,
} from './observations.repository';
import { StationsRepository } from '../stations/stations.repository';
import { IngestBatchDto, ObservationInputDto } from './dto/ingest-batch.dto';
import {
  IngestBatchResult,
  IngestOutcome,
  IngestRecordResult,
} from './dto/ingest-result.dto';
import {
  ObservationView,
  TimeWindowQueryDto,
} from './dto/query.dto';
import {
  RainfallAggregateQueryDto,
  RainfallAggregateResult,
  RainfallBucket,
} from './dto/rainfall-aggregate.dto';
import { ObservationEntity, ObservationPage } from './entities/observation.entity';
import { Cursor } from './cursor';

const DEFAULT_LIMIT = 100;
const RAINFALL_UNIT = 'mm';

@Injectable()
export class ObservationsService {
  constructor(
    private readonly repository: ObservationsRepository,
    private readonly stations: StationsRepository,
  ) {}

  /**
   * Ingest a batch with PER-RECORD semantics (no whole-batch abort). Each
   * record is processed independently in its own transaction; a mid-batch
   * failure only affects that record's result. The response reports the
   * outcome of every record so the client can retry exactly what didn't land.
   *
   * When a batchId is supplied it becomes an idempotency key:
   *   - same batchId + same payload  -> replay the stored first result
   *   - same batchId + different payload -> 409 token conflict
   */
  async ingest(
    stationId: string,
    dto: IngestBatchDto,
  ): Promise<IngestBatchResult> {
    const station = await this.stations.findById(stationId);
    if (station === null) {
      throw new NotFoundException(`Station "${stationId}" not found`);
    }

    if (dto.batchId === undefined) {
      return this.runBatch(stationId, dto.observations);
    }
    return this.ingestWithBatchId(stationId, dto.batchId, dto);
  }

  private async ingestWithBatchId(
    stationId: string,
    batchId: string,
    dto: IngestBatchDto,
  ): Promise<IngestBatchResult> {
    const payloadHash = this.hashPayload(stationId, dto);

    // Try to claim the batchId. Winner processes; everyone else replays or
    // conflicts based on the stored payload hash.
    try {
      await this.repository.claimBatch(batchId, stationId, payloadHash);
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        return this.replayOrConflict(batchId, payloadHash);
      }
      throw error;
    }

    const result = await this.runBatch(stationId, dto.observations);
    await this.repository.finalizeBatch(
      batchId,
      result as unknown as Prisma.InputJsonValue,
    );
    return result;
  }

  private async replayOrConflict(
    batchId: string,
    payloadHash: string,
  ): Promise<IngestBatchResult> {
    const existing = await this.repository.findBatch(batchId);
    if (existing === null) {
      // Extremely rare: row vanished between claim race and read.
      throw new ConflictException(`batch "${batchId}" is being processed`);
    }
    if (existing.payloadHash !== payloadHash) {
      throw new ConflictException(
        `batchId "${batchId}" already used with a different payload (token conflict)`,
      );
    }
    if (existing.result === null) {
      // Same payload, but the original request is still in flight.
      throw new ConflictException(
        `batch "${batchId}" is still being processed; retry shortly`,
      );
    }
    const replayed = existing.result as unknown as IngestBatchResult;
    return { ...replayed, replayed: true };
  }

  private async runBatch(
    stationId: string,
    observations: ObservationInputDto[],
  ): Promise<IngestBatchResult> {
    const results: IngestRecordResult[] = [];
    for (const record of observations) {
      results.push(await this.ingestOne(stationId, record));
    }
    return this.summarize(observations.length, results);
  }

  private hashPayload(stationId: string, dto: IngestBatchDto): string {
    // Order-sensitive canonical serialization of the ingest-relevant fields.
    const canonical = JSON.stringify({
      stationId,
      observations: dto.observations.map((o) => ({
        observationId: o.observationId,
        measurementType: o.measurementType,
        value: o.value,
        unit: o.unit,
        collectedAt: o.collectedAt,
        receivedAt: o.receivedAt,
        correctsObservationId: o.correctsObservationId ?? null,
        expectedHeadObservationId: o.expectedHeadObservationId ?? null,
        resumeToken: o.resumeToken ?? null,
      })),
    });
    return createHash('sha256').update(canonical).digest('hex');
  }

  private async ingestOne(
    stationId: string,
    record: ObservationInputDto,
  ): Promise<IngestRecordResult> {
    const input: PersistObservationInput = {
      observationId: record.observationId,
      stationId,
      measurementType: record.measurementType,
      value: record.value,
      unit: record.unit,
      collectedAt: new Date(record.collectedAt),
      receivedAt: new Date(record.receivedAt),
      correctsObservationId: record.correctsObservationId ?? null,
      resumeToken: record.resumeToken ?? null,
    };

    // Fast idempotency check: if this observation id already exists, it's a
    // duplicate re-send regardless of ordering.
    const existing = await this.repository.findByObservationId(
      stationId,
      record.observationId,
    );
    if (existing !== null) {
      return {
        observationId: record.observationId,
        outcome: IngestOutcome.DUPLICATE,
        seq: existing.seq.toString(),
        reason: 'observation id already stored',
      };
    }

    if (input.correctsObservationId === null) {
      return this.insertOriginal(record.observationId, input);
    }
    return this.insertCorrection(
      record.observationId,
      input,
      input.correctsObservationId,
      record.expectedHeadObservationId ?? null,
    );
  }

  private async insertOriginal(
    observationId: string,
    input: PersistObservationInput,
  ): Promise<IngestRecordResult> {
    try {
      const created = await this.repository.insertOriginal(input);
      return {
        observationId,
        outcome: IngestOutcome.APPLIED,
        seq: created.seq.toString(),
      };
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        // Lost a race with a concurrent insert of the same id -> duplicate.
        return {
          observationId,
          outcome: IngestOutcome.DUPLICATE,
          reason: 'concurrent insert of same observation id',
        };
      }
      return this.errorResult(observationId, error);
    }
  }

  private async insertCorrection(
    observationId: string,
    input: PersistObservationInput,
    targetObservationId: string,
    expectedHeadObservationId: string | null,
  ): Promise<IngestRecordResult> {
    // Cycle guard: a correction may not reference itself, which would close a
    // one-node correction loop. (Longer cycles are already impossible because a
    // brand-new observationId cannot yet be anyone's predecessor.)
    if (targetObservationId === observationId) {
      return {
        observationId,
        outcome: IngestOutcome.REJECTED,
        reason: 'a correction cannot reference itself (would form a cycle)',
      };
    }

    // Guard against dangling references: the target must exist. Out-of-order
    // arrival (correction before its target) is REJECTED so the client resends
    // once the base observation lands.
    const target = await this.repository.findByObservationId(
      input.stationId,
      targetObservationId,
    );
    if (target === null) {
      return {
        observationId,
        outcome: IngestOutcome.REJECTED,
        reason: `correction target "${targetObservationId}" not found (dangling reference)`,
      };
    }

    // Optimistic-concurrency pre-check: if the client asserted a head that is
    // no longer current, fail fast as STALE_CHAIN_HEAD with the real head. The
    // atomic write below is still the authoritative guard against races that
    // slip between this read and the transaction.
    if (expectedHeadObservationId !== null) {
      const staleResult = await this.staleHeadResultIfMismatched(
        observationId,
        input.stationId,
        targetObservationId,
        expectedHeadObservationId,
      );
      if (staleResult !== null) {
        return staleResult;
      }
    }

    try {
      const created = await this.repository.applyCorrection(
        input,
        targetObservationId,
      );
      return {
        observationId,
        outcome: IngestOutcome.APPLIED,
        seq: created.seq.toString(),
      };
    } catch (error) {
      if (error instanceof CorrectionTargetUnavailableError) {
        if (error.kind === 'missing') {
          return {
            observationId,
            outcome: IngestOutcome.REJECTED,
            reason: `correction target "${targetObservationId}" not found`,
          };
        }
        // Target was superseded by a concurrent correction. With an explicit
        // expected head this is a stale-head condition; otherwise a conflict.
        return this.supersededResult(
          observationId,
          input.stationId,
          targetObservationId,
          expectedHeadObservationId,
        );
      }
      if (this.isUniqueViolation(error) || this.isSerializationFailure(error)) {
        // Two corrections raced for the same target: either the unique index on
        // (stationId, correctsObservationId) let only one win, or the loser's
        // serializable transaction aborted. Both mean the head advanced.
        return this.supersededResult(
          observationId,
          input.stationId,
          targetObservationId,
          expectedHeadObservationId,
        );
      }
      return this.errorResult(observationId, error);
    }
  }

  /**
   * Returns a STALE_CHAIN_HEAD result when the current head of the target
   * lineage differs from the client's expected head; otherwise null.
   */
  private async staleHeadResultIfMismatched(
    observationId: string,
    stationId: string,
    targetObservationId: string,
    expectedHeadObservationId: string,
  ): Promise<IngestRecordResult | null> {
    const head = await this.repository.findLatestVersionOf(
      stationId,
      targetObservationId,
    );
    const currentHead = head?.observationId ?? targetObservationId;
    if (currentHead === expectedHeadObservationId) {
      return null;
    }
    return {
      observationId,
      outcome: IngestOutcome.STALE_CHAIN_HEAD,
      currentHead,
      reason: `expected head "${expectedHeadObservationId}" but current head is "${currentHead}"`,
    };
  }

  private async supersededResult(
    observationId: string,
    stationId: string,
    targetObservationId: string,
    expectedHeadObservationId: string | null,
  ): Promise<IngestRecordResult> {
    const head = await this.repository.findLatestVersionOf(
      stationId,
      targetObservationId,
    );
    const currentHead = head?.observationId ?? targetObservationId;
    if (expectedHeadObservationId !== null) {
      return {
        observationId,
        outcome: IngestOutcome.STALE_CHAIN_HEAD,
        currentHead,
        reason: `target "${targetObservationId}" was superseded; current head is "${currentHead}"`,
      };
    }
    return {
      observationId,
      outcome: IngestOutcome.CONFLICT,
      currentHead,
      reason: `concurrent correction of "${targetObservationId}" already committed`,
    };
  }

  async queryWindow(
    stationId: string,
    query: TimeWindowQueryDto,
  ): Promise<ObservationPage> {
    await this.assertStation(stationId);

    const limit = query.limit ?? DEFAULT_LIMIT;
    const onlyLatest = (query.view ?? ObservationView.LATEST) === ObservationView.LATEST;

    let afterSeq: bigint | undefined;
    if (query.cursor !== undefined) {
      try {
        afterSeq = Cursor.decode(query.cursor);
      } catch {
        throw new BadRequestException('invalid cursor');
      }
    }

    const rows = await this.repository.queryWindow({
      stationId,
      from: query.from !== undefined ? new Date(query.from) : undefined,
      to: query.to !== undefined ? new Date(query.to) : undefined,
      onlyLatest,
      afterSeq,
      limit,
    });

    const items = rows.map((r) => ObservationEntity.fromModel(r));
    const last = rows.at(-1);
    const nextCursor =
      rows.length === limit && last !== undefined
        ? Cursor.encode(last.seq)
        : null;

    return { items, nextCursor };
  }

  async currentValue(
    stationId: string,
    observationId: string,
  ): Promise<ObservationEntity> {
    await this.assertStation(stationId);
    const tip = await this.repository.findLatestVersionOf(
      stationId,
      observationId,
    );
    if (tip === null) {
      throw new NotFoundException(
        `observation "${observationId}" not found for station "${stationId}"`,
      );
    }
    return ObservationEntity.fromModel(tip);
  }

  async history(
    stationId: string,
    observationId: string,
  ): Promise<ObservationEntity[]> {
    await this.assertStation(stationId);
    const lineage = await this.repository.findLineage(stationId, observationId);
    if (lineage.length === 0) {
      throw new NotFoundException(
        `observation "${observationId}" not found for station "${stationId}"`,
      );
    }
    return lineage.map((o: Observation) => ObservationEntity.fromModel(o));
  }

  /**
   * Cumulative rainfall over COLLECTION time. Sums only the valid (current-tip)
   * version of each correction chain, so:
   *   - a corrected reading is counted once at its latest value;
   *   - superseded versions never contribute (no double counting);
   *   - late-arriving observations are ordered by collectedAt, so they land in
   *     the correct position and are never skipped.
   */
  async cumulativeRainfall(
    stationId: string,
    aggregateId: string,
    query: RainfallAggregateQueryDto,
  ): Promise<RainfallAggregateResult> {
    await this.assertStation(stationId);

    const from = query.from !== undefined ? new Date(query.from) : undefined;
    const to = query.to !== undefined ? new Date(query.to) : undefined;

    const rows = await this.repository.findValidByCollectedAt({
      stationId,
      measurementType: MeasurementType.RAINFALL,
      from,
      to,
    });

    let running = new Prisma.Decimal(0);
    const buckets: RainfallBucket[] = rows.map((row) => {
      running = running.plus(row.value);
      return {
        observationId: row.observationId,
        collectedAt: row.collectedAt,
        value: row.value.toString(),
        runningTotal: running.toString(),
      };
    });

    return {
      aggregateId,
      stationId,
      from: query.from ?? null,
      to: query.to ?? null,
      count: rows.length,
      total: running.toString(),
      unit: RAINFALL_UNIT,
      buckets,
    };
  }

  private async assertStation(stationId: string): Promise<void> {
    const station = await this.stations.findById(stationId);
    if (station === null) {
      throw new NotFoundException(`Station "${stationId}" not found`);
    }
  }

  private summarize(
    received: number,
    results: IngestRecordResult[],
  ): IngestBatchResult {
    const counts: Record<IngestOutcome, number> = {
      [IngestOutcome.APPLIED]: 0,
      [IngestOutcome.DUPLICATE]: 0,
      [IngestOutcome.CONFLICT]: 0,
      [IngestOutcome.REJECTED]: 0,
      [IngestOutcome.STALE_CHAIN_HEAD]: 0,
      [IngestOutcome.ERROR]: 0,
    };
    for (const r of results) {
      counts[r.outcome] += 1;
    }
    return {
      received,
      applied: counts[IngestOutcome.APPLIED],
      duplicates: counts[IngestOutcome.DUPLICATE],
      conflicts: counts[IngestOutcome.CONFLICT],
      rejected: counts[IngestOutcome.REJECTED],
      staleChainHeads: counts[IngestOutcome.STALE_CHAIN_HEAD],
      errors: counts[IngestOutcome.ERROR],
      results,
    };
  }

  private errorResult(
    observationId: string,
    error: unknown,
  ): IngestRecordResult {
    const reason =
      error instanceof Error ? error.message : 'unknown ingest error';
    return { observationId, outcome: IngestOutcome.ERROR, reason };
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === PRISMA_UNIQUE_VIOLATION
    );
  }

  private isSerializationFailure(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === PRISMA_SERIALIZATION_FAILURE
    );
  }
}
