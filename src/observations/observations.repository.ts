import { Injectable } from '@nestjs/common';
import {
  IngestBatch,
  MeasurementType,
  Observation,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface PersistObservationInput {
  observationId: string;
  stationId: string;
  measurementType: MeasurementType;
  value: Prisma.Decimal | number | string;
  unit: string;
  collectedAt: Date;
  receivedAt: Date;
  correctsObservationId: string | null;
  resumeToken: string | null;
}

export interface KeysetQueryInput {
  stationId: string;
  from: Date | undefined;
  to: Date | undefined;
  onlyLatest: boolean;
  afterSeq: bigint | undefined;
  limit: number;
}

/**
 * Prisma is a well-known error surface; codes we care about:
 *   P2002 -> unique constraint violation (idempotency or chain fork)
 *   P2034 -> transaction serialization failure / write conflict / deadlock
 */
export const PRISMA_UNIQUE_VIOLATION = 'P2002';
export const PRISMA_SERIALIZATION_FAILURE = 'P2034';

/**
 * Sole database gateway for observations. All correction-chain invariants are
 * implemented here inside serializable-safe transactions.
 */
@Injectable()
export class ObservationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByObservationId(
    stationId: string,
    observationId: string,
  ): Promise<Observation | null> {
    return this.prisma.observation.findUnique({
      where: { station_observation: { stationId, observationId } },
    });
  }

  /**
   * Insert an original observation. Idempotent: a duplicate id surfaces as a
   * P2002 that the service maps to a DUPLICATE outcome.
   */
  insertOriginal(input: PersistObservationInput): Promise<Observation> {
    return this.prisma.observation.create({
      data: this.toCreateData(input, null),
    });
  }

  /**
   * Apply a correction atomically:
   *   1. mark the target version's supersededBy = new observation id
   *   2. insert the new version with correctsObservationId = target
   *
   * Both statements run in ONE transaction, so concurrent readers never see a
   * torn state (both tips valid, or neither). The unique index on
   * (stationId, correctsObservationId) guarantees only one correction can win
   * for a given target -> a single deterministic chain.
   *
   * Returns the persisted correction row, or throws a Prisma P2002 when a
   * competing correction already superseded the target.
   */
  applyCorrection(
    input: PersistObservationInput,
    targetObservationId: string,
  ): Promise<Observation> {
    return this.prisma.$transaction(
      async (tx) => {
        // Conditionally supersede the target ONLY if it is still a valid tip.
        // updateMany with supersededBy: null makes the mark idempotent and
        // race-safe: the loser updates 0 rows.
        const marked = await tx.observation.updateMany({
          where: {
            stationId: input.stationId,
            observationId: targetObservationId,
            supersededBy: null,
          },
          data: { supersededBy: input.observationId },
        });

        if (marked.count === 0) {
          // Either the target does not exist, or it was already superseded.
          const target = await tx.observation.findUnique({
            where: {
              station_observation: {
                stationId: input.stationId,
                observationId: targetObservationId,
              },
            },
            select: { seq: true },
          });
          // Signal via a typed error the service can classify.
          throw new CorrectionTargetUnavailableError(
            target === null ? 'missing' : 'superseded',
          );
        }

        return tx.observation.create({
          data: this.toCreateData(input, targetObservationId),
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  /**
   * Current valid version for a single observation lineage identified by any
   * member's observationId is not needed; callers query by the tip via
   * keyset. This returns the current tip row for a given observationId.
   */
  async findLatestVersionOf(
    stationId: string,
    observationId: string,
  ): Promise<Observation | null> {
    const row = await this.prisma.observation.findUnique({
      where: { station_observation: { stationId, observationId } },
    });
    if (row === null) {
      return null;
    }
    let current = row;
    // Walk forward along supersededBy to the tip. Chains are short in practice.
    while (current.supersededBy !== null) {
      const next: Observation | null =
        await this.prisma.observation.findUnique({
          where: {
            station_observation: {
              stationId,
              observationId: current.supersededBy,
            },
          },
        });
      if (next === null) {
        break;
      }
      current = next;
    }
    return current;
  }

  /**
   * Keyset-paginated window query. Ordering is (collectedAt, seq) but the
   * cursor is the monotonic seq, so appends during paging never cause skips
   * or duplicates. `onlyLatest` filters to current tips.
   */
  queryWindow(input: KeysetQueryInput): Promise<Observation[]> {
    const where: Prisma.ObservationWhereInput = {
      stationId: input.stationId,
      ...(input.onlyLatest ? { supersededBy: null } : {}),
    };

    if (input.from !== undefined || input.to !== undefined) {
      where.collectedAt = {
        ...(input.from !== undefined ? { gte: input.from } : {}),
        ...(input.to !== undefined ? { lte: input.to } : {}),
      };
    }

    if (input.afterSeq !== undefined) {
      where.seq = { gt: input.afterSeq };
    }

    return this.prisma.observation.findMany({
      where,
      orderBy: { seq: 'asc' },
      take: input.limit,
    });
  }

  /**
   * Valid (current-tip) observations of a given measurement type within an
   * optional collection-time window, ordered by collectedAt. "Valid" means the
   * row is the current head of its correction chain (supersededBy IS NULL), so
   * superseded versions never contribute and each lineage counts exactly once.
   */
  findValidByCollectedAt(input: {
    stationId: string;
    measurementType: MeasurementType;
    from: Date | undefined;
    to: Date | undefined;
  }): Promise<Observation[]> {
    const where: Prisma.ObservationWhereInput = {
      stationId: input.stationId,
      measurementType: input.measurementType,
      supersededBy: null,
    };

    if (input.from !== undefined || input.to !== undefined) {
      where.collectedAt = {
        ...(input.from !== undefined ? { gte: input.from } : {}),
        ...(input.to !== undefined ? { lte: input.to } : {}),
      };
    }

    return this.prisma.observation.findMany({
      where,
      orderBy: [{ collectedAt: 'asc' }, { seq: 'asc' }],
    });
  }

  /** Full history (all versions) for a lineage reachable from observationId. */
  async findLineage(
    stationId: string,
    observationId: string,
  ): Promise<Observation[]> {
    // Collect the whole connected chain by walking both directions.
    const start = await this.prisma.observation.findUnique({
      where: { station_observation: { stationId, observationId } },
    });
    if (start === null) {
      return [];
    }

    const chain: Observation[] = [start];

    // Walk backwards via correctsObservationId.
    let backCursor: string | null = start.correctsObservationId;
    while (backCursor !== null) {
      const prev: Observation | null =
        await this.prisma.observation.findUnique({
          where: {
            station_observation: { stationId, observationId: backCursor },
          },
        });
      if (prev === null) {
        break;
      }
      chain.unshift(prev);
      backCursor = prev.correctsObservationId;
    }

    // Walk forwards via supersededBy.
    let fwdCursor: string | null = start.supersededBy;
    while (fwdCursor !== null) {
      const next: Observation | null =
        await this.prisma.observation.findUnique({
          where: {
            station_observation: { stationId, observationId: fwdCursor },
          },
        });
      if (next === null) {
        break;
      }
      chain.push(next);
      fwdCursor = next.supersededBy;
    }

    return chain;
  }

  private toCreateData(
    input: PersistObservationInput,
    correctsObservationId: string | null,
  ): Prisma.ObservationCreateInput {
    return {
      observationId: input.observationId,
      station: { connect: { id: input.stationId } },
      measurementType: input.measurementType,
      value: new Prisma.Decimal(input.value),
      unit: input.unit,
      collectedAt: input.collectedAt,
      receivedAt: input.receivedAt,
      correctsObservationId,
      supersededBy: null,
      resumeToken: input.resumeToken,
    };
  }

  // ---- Batch idempotency ledger ----

  findBatch(batchId: string): Promise<IngestBatch | null> {
    return this.prisma.ingestBatch.findUnique({ where: { batchId } });
  }

  /**
   * Attempt to claim a batchId. Returns the created placeholder row on success.
   * A concurrent claim of the same batchId surfaces as a P2002 the caller maps
   * to "already in-flight / stored".
   */
  claimBatch(
    batchId: string,
    stationId: string,
    payloadHash: string,
  ): Promise<IngestBatch> {
    return this.prisma.ingestBatch.create({
      data: { batchId, stationId, payloadHash, result: Prisma.JsonNull },
    });
  }

  finalizeBatch(
    batchId: string,
    result: Prisma.InputJsonValue,
  ): Promise<IngestBatch> {
    return this.prisma.ingestBatch.update({
      where: { batchId },
      data: { result },
    });
  }
}

/** Thrown inside applyCorrection when the target cannot be superseded. */
export class CorrectionTargetUnavailableError extends Error {
  constructor(public readonly kind: 'missing' | 'superseded') {
    super(`correction target ${kind}`);
    this.name = 'CorrectionTargetUnavailableError';
  }
}
