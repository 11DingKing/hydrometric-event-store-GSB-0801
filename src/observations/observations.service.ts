import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Observation, Prisma } from '@prisma/client';
import {
  CorrectionTargetUnavailableError,
  ObservationsRepository,
  PersistObservationInput,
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
import { ObservationEntity, ObservationPage } from './entities/observation.entity';
import { Cursor } from './cursor';

const DEFAULT_LIMIT = 100;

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
   */
  async ingest(
    stationId: string,
    dto: IngestBatchDto,
  ): Promise<IngestBatchResult> {
    const station = await this.stations.findById(stationId);
    if (station === null) {
      throw new NotFoundException(`Station "${stationId}" not found`);
    }

    const results: IngestRecordResult[] = [];
    for (const record of dto.observations) {
      results.push(await this.ingestOne(stationId, record));
    }

    return this.summarize(dto.observations.length, results);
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
  ): Promise<IngestRecordResult> {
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
        return {
          observationId,
          outcome: IngestOutcome.CONFLICT,
          reason: `target "${targetObservationId}" already superseded by another correction`,
        };
      }
      if (this.isUniqueViolation(error)) {
        // Two corrections raced for the same target; the unique index on
        // (stationId, correctsObservationId) let only one win.
        return {
          observationId,
          outcome: IngestOutcome.CONFLICT,
          reason: `concurrent correction of "${targetObservationId}" already committed`,
        };
      }
      return this.errorResult(observationId, error);
    }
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
}
