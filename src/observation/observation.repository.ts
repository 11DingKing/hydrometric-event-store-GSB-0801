import { Injectable } from '@nestjs/common';
import { BatchRequest, Observation, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type DbClient = Prisma.TransactionClient | PrismaService;

export interface InsertObservationInput {
  obsId: string;
  stationId: string;
  collectedAt: Date;
  receivedAt: Date;
  value: Prisma.Decimal;
  unit: string;
  breakpointToken?: string | null;
  correctsId?: bigint | null;
  rootId: bigint;
  version: number;
}

/**
 * Row shape of the "latest valid version" (chain head) projection.
 * Returned by the raw DISTINCT ON query used for time-window/current-value reads.
 */
export interface HeadObservationRow {
  id: bigint;
  obsId: string;
  stationId: string;
  collectedAt: Date;
  receivedAt: Date;
  value: Prisma.Decimal;
  unit: string;
  breakpointToken: string | null;
  correctsId: bigint | null;
  rootId: bigint;
  version: number;
  createdAt: Date;
}

@Injectable()
export class ObservationRepository {
  constructor(private readonly prisma: PrismaService) {}

  runInTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    isolationLevel: Prisma.TransactionIsolationLevel = Prisma.TransactionIsolationLevel.ReadCommitted,
  ): Promise<T> {
    return this.prisma.$transaction(fn, { isolationLevel });
  }

  /**
   * Acquire a transaction-scoped PostgreSQL advisory lock derived from a
   * stationId + batchId. Serializes concurrent requests carrying the same
   * idempotency key so only one of them performs the ingest; the others wait
   * and then replay the stored result. The lock is released automatically at
   * transaction commit/rollback.
   */
  async acquireBatchLock(
    client: DbClient,
    stationId: string,
    batchId: string,
  ): Promise<void> {
    // hashtextextended produces a stable int8; use a fixed salt for this app.
    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${stationId} || ':' || ${batchId}, 0))`;
  }

  async findManyByObsIds(
    client: DbClient,
    stationId: string,
    obsIds: string[],
  ): Promise<Observation[]> {
    if (obsIds.length === 0) {
      return [];
    }
    return client.observation.findMany({
      where: { stationId, obsId: { in: obsIds } },
    });
  }

  async findByObsId(
    client: DbClient,
    stationId: string,
    obsId: string,
  ): Promise<Observation | null> {
    return client.observation.findUnique({
      where: { stationId_obsId: { stationId, obsId } },
    });
  }

  /**
   * Lock the root row of a correction chain with SELECT ... FOR UPDATE.
   * Used to serialize concurrent corrections to the same logical observation
   * so that they form exactly one deterministic chain.
   */
  async lockRootForUpdate(
    client: DbClient,
    rootId: bigint,
  ): Promise<{ id: bigint } | null> {
    const rows = await client.$queryRaw<{ id: bigint }[]>`
      SELECT id
      FROM observations
      WHERE id = ${rootId}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async findChainHeadByRootId(
    client: DbClient,
    rootId: bigint,
  ): Promise<Observation | null> {
    return client.observation.findFirst({
      where: { rootId },
      orderBy: { version: 'desc' },
    });
  }

  async insertOriginal(
    client: DbClient,
    input: InsertObservationInput,
  ): Promise<Observation> {
    return client.observation.create({
      data: {
        obsId: input.obsId,
        stationId: input.stationId,
        collectedAt: input.collectedAt,
        receivedAt: input.receivedAt,
        value: input.value,
        unit: input.unit,
        breakpointToken: input.breakpointToken ?? null,
        correctsId: null,
        rootId: input.rootId,
        version: 1,
      },
    });
  }

  async insertCorrection(
    client: DbClient,
    input: InsertObservationInput & { correctsId: bigint },
  ): Promise<Observation> {
    return client.observation.create({
      data: {
        obsId: input.obsId,
        stationId: input.stationId,
        collectedAt: input.collectedAt,
        receivedAt: input.receivedAt,
        value: input.value,
        unit: input.unit,
        breakpointToken: input.breakpointToken ?? null,
        correctsId: input.correctsId,
        rootId: input.rootId,
        version: input.version,
      },
    });
  }

  /**
   * Read a page of latest-valid-version (chain-head) observations using a
   * single snapshot query. `root.collected_at` is the original event time, so
   * time windows are stable even after corrections arrive late.
   *
   * Keyset pagination on the internal monotonic id guarantees no loss or
   * duplication under concurrent writes; the result order is id ascending.
   */
  async findHeads(
    client: DbClient,
    params: {
      stationId: string;
      afterId: bigint | null;
      fromCollectedAt?: Date;
      toCollectedAt?: Date;
      limit: number;
    },
  ): Promise<HeadObservationRow[]> {
    const conditions: Prisma.Sql[] = [Prisma.sql`h."stationId" = ${params.stationId}`];
    if (params.afterId !== null) {
      conditions.push(Prisma.sql`h.id > ${params.afterId}`);
    }
    if (params.fromCollectedAt) {
      conditions.push(Prisma.sql`orig.collected_at >= ${params.fromCollectedAt}`);
    }
    if (params.toCollectedAt) {
      conditions.push(Prisma.sql`orig.collected_at <= ${params.toCollectedAt}`);
    }
    const whereClause = Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;

    return client.$queryRaw<HeadObservationRow[]>`
      WITH latest AS (
        SELECT DISTINCT ON (o.root_id)
          o.id, o.obs_id AS "obsId", o.station_id AS "stationId",
          o.collected_at AS "collectedAt", o.received_at AS "receivedAt",
          o.value, o.unit, o.breakpoint_token AS "breakpointToken",
          o.corrects_id AS "correctsId", o.root_id AS "rootId",
          o.version, o.created_at AS "createdAt"
        FROM observations o
        WHERE o.station_id = ${params.stationId}
        ORDER BY o.root_id, o.version DESC
      )
      SELECT h.id, h."obsId", h."stationId", h."collectedAt", h."receivedAt",
             h.value, h.unit, h."breakpointToken", h."correctsId", h."rootId",
             h.version, h."createdAt"
      FROM latest h
      JOIN observations orig ON orig.id = h."rootId"
      ${whereClause}
      ORDER BY h.id ASC
      LIMIT ${params.limit}::integer
    `;
  }

  async findChainByObsId(
    client: DbClient,
    stationId: string,
    obsId: string,
  ): Promise<Observation[]> {
    const root = await client.observation.findUnique({
      where: { stationId_obsId: { stationId, obsId } },
      select: { rootId: true },
    });
    if (!root) {
      return [];
    }
    return client.observation.findMany({
      where: { rootId: root.rootId },
      orderBy: { version: 'asc' },
    });
  }

  async countAll(client: DbClient, stationId: string): Promise<number> {
    return client.observation.count({ where: { stationId } });
  }

  /**
   * Return the single most recent chain head for a station, ordered by the
   * original (root) collection time, breaking ties by version.
   */
  async findCurrentHead(
    client: DbClient,
    stationId: string,
  ): Promise<HeadObservationRow | null> {
    const rows = await client.$queryRaw<HeadObservationRow[]>`
      WITH latest AS (
        SELECT DISTINCT ON (o.root_id)
          o.id, o.obs_id AS "obsId", o.station_id AS "stationId",
          o.collected_at AS "collectedAt", o.received_at AS "receivedAt",
          o.value, o.unit, o.breakpoint_token AS "breakpointToken",
          o.corrects_id AS "correctsId", o.root_id AS "rootId",
          o.version, o.created_at AS "createdAt"
        FROM observations o
        WHERE o.station_id = ${stationId}
        ORDER BY o.root_id, o.version DESC
      )
      SELECT l.id, l."obsId", l."stationId", l."collectedAt", l."receivedAt",
             l.value, l.unit, l."breakpointToken", l."correctsId", l."rootId",
             l.version, l."createdAt"
      FROM latest l
      JOIN observations orig ON orig.id = l."rootId"
      ORDER BY orig.collected_at DESC, l.version DESC
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  // ---------------------------------------------------------------------------
  // Batch request idempotency records
  // ---------------------------------------------------------------------------

  async findBatchRequest(
    client: DbClient,
    stationId: string,
    batchId: string,
  ): Promise<BatchRequest | null> {
    return client.batchRequest.findUnique({
      where: { stationId_batchId: { stationId, batchId } },
    });
  }

  async createBatchRequest(
    client: DbClient,
    data: {
      batchId: string;
      stationId: string;
      payloadHash: string;
      itemCount: number;
      result: Prisma.InputJsonValue;
    },
  ): Promise<BatchRequest> {
    return client.batchRequest.create({ data });
  }

  // ---------------------------------------------------------------------------
  // Aggregation
  // ---------------------------------------------------------------------------

  /**
   * Sum the latest valid version of every RAINFALL chain whose ORIGINAL
   * (root) collection time falls within [from, to]. Corrections never change
   * the window membership (the root's collectedAt is used), and each chain
   * contributes exactly once via DISTINCT ON, so duplicates/superseded
   * versions are never counted twice. Returns the total plus the contributing
   * heads ordered by original collection time.
   */
  async sumRainfallHeads(
    client: DbClient,
    stationId: string,
    from: Date | undefined,
    to: Date | undefined,
  ): Promise<{ total: number; count: number; items: HeadObservationRow[] }> {
    const conditions: Prisma.Sql[] = [
      Prisma.sql`h."stationId" = ${stationId}`,
      Prisma.sql`h.unit = 'mm'`,
    ];
    if (from) conditions.push(Prisma.sql`orig.collected_at >= ${from}`);
    if (to) conditions.push(Prisma.sql`orig.collected_at <= ${to}`);
    const whereClause = Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;

    const rows = await client.$queryRaw<HeadObservationRow[]>`
      WITH latest AS (
        SELECT DISTINCT ON (o.root_id)
          o.id, o.obs_id AS "obsId", o.station_id AS "stationId",
          o.collected_at AS "collectedAt", o.received_at AS "receivedAt",
          o.value, o.unit, o.breakpoint_token AS "breakpointToken",
          o.corrects_id AS "correctsId", o.root_id AS "rootId",
          o.version, o.created_at AS "createdAt"
        FROM observations o
        WHERE o.station_id = ${stationId} AND o.unit = 'mm'
        ORDER BY o.root_id, o.version DESC
      )
      SELECT h.id, h."obsId", h."stationId", h."collectedAt", h."receivedAt",
             h.value, h.unit, h."breakpointToken", h."correctsId", h."rootId",
             h.version, h."createdAt"
      FROM latest h
      JOIN observations orig ON orig.id = h."rootId"
      ${whereClause}
      ORDER BY orig.collected_at ASC, h.id ASC
    `;

    const total = Math.round(rows.reduce((sum, r) => sum + Number(r.value), 0) * 10000) / 10000;
    return { total, count: rows.length, items: rows };
  }
}
