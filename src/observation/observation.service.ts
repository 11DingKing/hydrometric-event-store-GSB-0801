import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Observation, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StationRepository } from '../station/station.repository';
import { InvalidBreakpointTokenError, decodeToken, encodeToken } from '../common/breakpoint-token';
import { BatchIdConflictException } from '../common/errors/batch-id-conflict.exception';
import { StaleChainHeadException } from '../common/errors/stale-chain-head.exception';
import { hashPayload } from '../common/payload-hash';
import { BatchWriteDto } from './dto/batch-write.dto';
import {
  BatchWriteResultDto,
  ObservationDto,
  PaginatedObservationsDto,
  RainfallAggregateDto,
} from './dto/observation-response.dto';
import {
  DbClient,
  HeadObservationRow,
  ObservationRepository,
} from './observation.repository';

interface NormalizedInput {
  obsId: string;
  stationId: string;
  collectedAt: Date;
  receivedAt: Date;
  value: Prisma.Decimal;
  unit: string;
  breakpointToken: string | null;
  correctsObsId: string | null;
  expectedHeadObservationId: string | null;
}

const MAX_CORRECTION_HOPS = 100;

@Injectable()
export class ObservationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repository: ObservationRepository,
    private readonly stationRepository: StationRepository,
  ) {}

  // ---------------------------------------------------------------------------
  // Batch write (all-or-nothing atomic)
  // ---------------------------------------------------------------------------

  async batchWrite(stationId: string, dto: BatchWriteDto): Promise<BatchWriteResultDto> {
    if (!(await this.stationRepository.exists(stationId))) {
      throw new NotFoundException(`Station '${stationId}' not found`);
    }

    const inputs = this.normalizeAndValidate(stationId, dto);
    const { dedupedInputs, intraBatchDuplicates } = this.detectIntraBatchDuplicates(inputs);
    const payloadHash = hashPayload(dto.observations);

    // The whole batch is wrapped in a single transaction and uses SELECT ...
    // FOR UPDATE on correction-chain roots plus an expected-head optimistic
    // check. A broken-chain reference, conflicting duplicate, stale head, or
    // any other validation failure aborts the transaction and rolls back
    // every record in the batch (including the batchId idempotency record).
    return this.repository.runInTransaction(async (tx) => {
      // Serialize concurrent requests sharing the same batchId so replays
      // never race with the original ingest (advisory lock is auto-released
      // at commit/rollback).
      if (dto.batchId) {
        await this.repository.acquireBatchLock(tx, stationId, dto.batchId);
      }

      // --- Batch-level idempotency (batchId) -------------------------------
      // If a batchId was supplied and already processed, either replay the
      // stored result (identical payload) or reject as a token conflict
      // (different payload). The unique (stationId, batchId) index guarantees
      // exactly-once processing even under concurrent replays.
      if (dto.batchId) {
        const prior = await this.repository.findBatchRequest(tx, stationId, dto.batchId);
        if (prior) {
          if (prior.payloadHash !== payloadHash) {
            throw new BatchIdConflictException(dto.batchId);
          }
          return prior.result as unknown as BatchWriteResultDto;
        }
      }

      const result = await this.ingestBatch(tx, stationId, dedupedInputs, intraBatchDuplicates);

      if (dto.batchId) {
        await this.repository.createBatchRequest(tx, {
          batchId: dto.batchId,
          stationId,
          payloadHash,
          itemCount: dto.observations.length,
          result: result as unknown as Prisma.InputJsonValue,
        });
      }
      return result;
    });
  }

  private async ingestBatch(
    tx: DbClient,
    stationId: string,
    dedupedInputs: NormalizedInput[],
    intraBatchDuplicates: number,
  ): Promise<BatchWriteResultDto> {
    // Load both the records whose obsIds are being written AND any records
    // they correct, so cross-batch corrections can resolve their target.
    const lookupIds = new Set<string>(dedupedInputs.map((i) => i.obsId));
    for (const input of dedupedInputs) {
      if (input.correctsObsId) {
        lookupIds.add(input.correctsObsId);
      }
    }
    const existing = await this.repository.findManyByObsIds(
      tx,
      stationId,
      [...lookupIds],
    );
    const existingByObsId = new Map(existing.map((o) => [o.obsId, o]));

    const originals: NormalizedInput[] = [];
    const corrections: NormalizedInput[] = [];
    const insertedObsIds: string[] = [];
    const duplicateObsIds: string[] = [];
    let duplicatesSkipped = intraBatchDuplicates;
    let correctionsAppended = 0;

    // Resolve each item against already-persisted records.
    for (const input of dedupedInputs) {
      const existingRecord = existingByObsId.get(input.obsId);
      if (existingRecord) {
        if (this.isIdempotentDuplicate(existingRecord, input)) {
          duplicatesSkipped += 1;
          duplicateObsIds.push(input.obsId);
          continue;
        }
        throw new BadRequestException(
          `Observation '${input.obsId}' already exists with different content; raw observations are immutable`,
        );
      }

      if (input.correctsObsId) {
        corrections.push(input);
      } else {
        originals.push(input);
      }
    }

    // Insert originals first. They own rootId == their own id, so we insert
    // with a placeholder then set rootId to the generated id.
    for (const original of originals) {
      const created = await this.repository.insertOriginal(tx, {
        ...original,
        rootId: 0n,
        version: 1,
      });
      await this.setRootId(tx, created.id, created.id);
      created.rootId = created.id;
      existingByObsId.set(created.obsId, created);
      insertedObsIds.push(created.obsId);
    }

    // Topologically order corrections within the batch so a correction that
    // targets another record in this same batch is inserted after its target.
    const ordered = this.orderCorrections(corrections);
    for (const correction of ordered) {
      const targetObsId = correction.correctsObsId;
      if (!targetObsId) continue;

      const target = existingByObsId.get(targetObsId);
      if (!target) {
        throw new BadRequestException(
          `Correction '${correction.obsId}' references unknown observation '${targetObsId}' (broken chain)`,
        );
      }
      if (target.unit !== correction.unit) {
        throw new BadRequestException(
          `Correction '${correction.obsId}' unit '${correction.unit}' does not match target unit '${target.unit}'`,
        );
      }

      // Serialize concurrent corrections to the same chain by locking the
      // root row, then appending at the current head. This guarantees a
      // single, linear, deterministic chain even under concurrent requests.
      const lockedRoot = await this.repository.lockRootForUpdate(tx, target.rootId);
      if (!lockedRoot) {
        throw new BadRequestException(
          `Correction chain root for '${targetObsId}' is missing`,
        );
      }
      const head = await this.repository.findChainHeadByRootId(tx, target.rootId);
      if (!head) {
        throw new BadRequestException(
          `Correction chain head for '${targetObsId}' is missing`,
        );
      }

      // Optimistic concurrency: if the client stated which obsId it expects
      // as the current head, verify it still is. If another correction
      // advanced the chain first, reject with STALE_CHAIN_HEAD and return the
      // actual current head so the client can rebase.
      if (correction.expectedHeadObservationId) {
        if (head.obsId !== correction.expectedHeadObservationId) {
          throw new StaleChainHeadException(this.serializeObservation(head));
        }
      }

      // The correction is always appended AFTER the current head, and
      // correctsId points backward at that already-committed head with a
      // strictly increasing version. Because a new row cannot point at a row
      // inserted later, no correction cycle is structurally possible; a
      // stale expectedHeadObservationId is rejected above before append.
      const created = await this.repository.insertCorrection(tx, {
        ...correction,
        correctsId: head.id,
        rootId: target.rootId,
        version: head.version + 1,
      });
      existingByObsId.set(created.obsId, created);
      insertedObsIds.push(created.obsId);
      correctionsAppended += 1;
    }

    return {
      inserted: insertedObsIds.length,
      duplicatesSkipped,
      correctionsAppended,
      insertedObsIds,
      duplicateObsIds,
    } satisfies BatchWriteResultDto;
  }

  // ---------------------------------------------------------------------------
  // Reads (snapshot-isolated)
  // ---------------------------------------------------------------------------

  async list(
    stationId: string,
    params: {
      from?: Date;
      to?: Date;
      token?: string;
      limit: number;
      includeHistory?: boolean;
    },
  ): Promise<PaginatedObservationsDto> {
    if (!(await this.stationRepository.exists(stationId))) {
      throw new NotFoundException(`Station '${stationId}' not found`);
    }

    let afterId: bigint | null = null;
    if (params.token) {
      try {
        afterId = decodeToken(params.token).afterId;
      } catch (err) {
        if (err instanceof InvalidBreakpointTokenError) {
          throw new BadRequestException(err.message);
        }
        throw err;
      }
    }

    return this.repository.runInTransaction(async (tx) => {
      const heads = await this.repository.findHeads(tx, {
        stationId,
        afterId,
        fromCollectedAt: params.from,
        toCollectedAt: params.to,
        limit: params.limit + 1,
      });

      const hasMore = heads.length > params.limit;
      const page = hasMore ? heads.slice(0, params.limit) : heads;

      let items: ObservationDto[];
      if (params.includeHistory) {
        const chains = await Promise.all(
          page.map((h) =>
            this.repository.findChainByObsId(tx, stationId, h.obsId),
          ),
        );
        items = page.map((head, idx) => this.serializeChain(chains[idx]));
      } else {
        items = page.map((h) => this.serializeHead(h));
      }

      const last = page[page.length - 1];
      // Always emit a cursor to the last delivered item. This serves both
      // pagination (next page) and continuous polling: after catching up (a
      // short page) the client keeps using nextToken and gets newly arrived
      // heads without losing or re-reading anything.
      const nextToken = last ? encodeToken({ afterId: last.id }) : null;

      return {
        items,
        nextToken,
        snapshotAt: new Date().toISOString(),
      } satisfies PaginatedObservationsDto;
    }, Prisma.TransactionIsolationLevel.RepeatableRead);
  }

  async currentValue(stationId: string): Promise<ObservationDto | null> {
    if (!(await this.stationRepository.exists(stationId))) {
      throw new NotFoundException(`Station '${stationId}' not found`);
    }
    return this.repository.runInTransaction(async (tx) => {
      const head = await this.repository.findCurrentHead(tx, stationId);
      if (!head) {
        return null;
      }
      return this.serializeHead(head);
    }, Prisma.TransactionIsolationLevel.RepeatableRead);
  }

  async history(stationId: string, obsId: string): Promise<ObservationDto> {
    if (!(await this.stationRepository.exists(stationId))) {
      throw new NotFoundException(`Station '${stationId}' not found`);
    }
    const chain = await this.repository.findChainByObsId(
      this.prisma,
      stationId,
      obsId,
    );
    if (chain.length === 0) {
      throw new NotFoundException(`Observation '${obsId}' not found`);
    }
    return this.serializeChain(chain);
  }

  async aggregateRainfall(
    stationId: string,
    params: { aggregateId: string; from?: Date; to?: Date },
  ): Promise<RainfallAggregateDto> {
    if (!(await this.stationRepository.exists(stationId))) {
      throw new NotFoundException(`Station '${stationId}' not found`);
    }
    return this.repository.runInTransaction(async (tx) => {
      const { total, count, items } = await this.repository.sumRainfallHeads(
        tx,
        stationId,
        params.from,
        params.to,
      );
      return {
        aggregateId: params.aggregateId,
        stationId,
        total,
        count,
        from: params.from?.toISOString(),
        to: params.to?.toISOString(),
        items: items.map((i) => this.serializeHead(i)),
        snapshotAt: new Date().toISOString(),
      } satisfies RainfallAggregateDto;
    }, Prisma.TransactionIsolationLevel.RepeatableRead);
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private normalizeAndValidate(
    stationId: string,
    dto: BatchWriteDto,
  ): NormalizedInput[] {
    return dto.observations.map((o) => {
      const collectedAt = new Date(o.collectedAt);
      const receivedAt = new Date(o.receivedAt);
      if (Number.isNaN(collectedAt.getTime())) {
        throw new BadRequestException(`Invalid collectedAt for '${o.obsId}'`);
      }
      if (Number.isNaN(receivedAt.getTime())) {
        throw new BadRequestException(`Invalid receivedAt for '${o.obsId}'`);
      }
      if (o.value === null || o.value === undefined || Number.isNaN(o.value)) {
        throw new BadRequestException(`Invalid value for '${o.obsId}'`);
      }
      return {
        obsId: o.obsId,
        stationId,
        collectedAt,
        receivedAt,
        value: new Prisma.Decimal(o.value),
        unit: o.unit,
        breakpointToken: o.breakpointToken ?? null,
        correctsObsId: o.correctsObsId ?? null,
        expectedHeadObservationId: o.expectedHeadObservationId ?? null,
      };
    });
  }

  private detectIntraBatchDuplicates(inputs: NormalizedInput[]): {
    dedupedInputs: NormalizedInput[];
    intraBatchDuplicates: number;
  } {
    const seen = new Map<string, NormalizedInput>();
    let intraBatchDuplicates = 0;
    for (const input of inputs) {
      const existing = seen.get(input.obsId);
      if (!existing) {
        seen.set(input.obsId, input);
        continue;
      }
      if (this.isSameInput(existing, input)) {
        intraBatchDuplicates += 1;
        continue;
      }
      throw new BadRequestException(
        `Observation '${input.obsId}' appears multiple times in the batch with different content`,
      );
    }
    return { dedupedInputs: [...seen.values()], intraBatchDuplicates };
  }

  private isSameInput(a: NormalizedInput, b: NormalizedInput): boolean {
    return (
      a.obsId === b.obsId &&
      a.collectedAt.getTime() === b.collectedAt.getTime() &&
      a.receivedAt.getTime() === b.receivedAt.getTime() &&
      a.value.equals(b.value) &&
      a.unit === b.unit &&
      a.breakpointToken === b.breakpointToken &&
      a.correctsObsId === b.correctsObsId
    );
  }

  private isIdempotentDuplicate(record: Observation, input: NormalizedInput): boolean {
    return (
      record.collectedAt.getTime() === input.collectedAt.getTime() &&
      record.receivedAt.getTime() === input.receivedAt.getTime() &&
      new Prisma.Decimal(record.value).equals(input.value) &&
      record.unit === input.unit &&
      (record.breakpointToken ?? null) === (input.breakpointToken ?? null) &&
      (record.correctsId === null) === (input.correctsObsId === null)
    );
  }

  private orderCorrections(corrections: NormalizedInput[]): NormalizedInput[] {
    if (corrections.length <= 1) return corrections;
    const byObsId = new Map(corrections.map((c) => [c.obsId, c]));
    const visited = new Set<string>();
    const result: NormalizedInput[] = [];

    const visit = (c: NormalizedInput, stack: Set<string>): void => {
      if (visited.has(c.obsId)) return;
      if (stack.has(c.obsId)) {
        throw new BadRequestException(
          `Correction cycle detected involving '${c.obsId}'`,
        );
      }
      stack.add(c.obsId);
      if (c.correctsObsId) {
        const dep = byObsId.get(c.correctsObsId);
        if (dep) visit(dep, stack);
      }
      stack.delete(c.obsId);
      visited.add(c.obsId);
      result.push(c);
    };

    let hops = 0;
    for (const c of corrections) {
      hops += 1;
      if (hops > MAX_CORRECTION_HOPS * corrections.length) {
        throw new BadRequestException('Correction chain too deep');
      }
      visit(c, new Set());
    }
    return result;
  }

  private async setRootId(tx: DbClient, id: bigint, rootId: bigint): Promise<void> {
    await tx.$executeRaw`UPDATE observations SET root_id = ${rootId} WHERE id = ${id}`;
  }

  private serializeHead(row: HeadObservationRow): ObservationDto {
    return {
      id: row.id.toString(),
      obsId: row.obsId,
      stationId: row.stationId,
      collectedAt: row.collectedAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      value: Number(row.value),
      unit: row.unit,
      breakpointToken: row.breakpointToken,
      correctsId: row.correctsId !== null ? row.correctsId.toString() : null,
      rootId: row.rootId.toString(),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private serializeObservation(v: Observation): ObservationDto {
    return {
      id: v.id.toString(),
      obsId: v.obsId,
      stationId: v.stationId,
      collectedAt: v.collectedAt.toISOString(),
      receivedAt: v.receivedAt.toISOString(),
      value: Number(v.value),
      unit: v.unit,
      breakpointToken: v.breakpointToken,
      correctsId: v.correctsId !== null ? v.correctsId.toString() : null,
      rootId: v.rootId.toString(),
      version: v.version,
      createdAt: v.createdAt.toISOString(),
    };
  }

  private serializeChain(chain: Observation[]): ObservationDto {
    if (chain.length === 0) {
      throw new Error('serializeChain called with empty chain');
    }
    const versions = chain.map((v) => this.serializeObservation(v));
    const latest = versions[versions.length - 1];
    return { ...latest, versions } as ObservationDto & { versions: ObservationDto[] };
  }
}
