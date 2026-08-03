import { Injectable } from '@nestjs/common';
import { Observation, ObservationChainHead, ObservationType, IngestBatch, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface ObservationRecord {
  seq: string;
  stationId: string;
  observationId: string;
  chainRootObservationId: string;
  type: ObservationType;
  value: number;
  unit: string;
  collectedAt: string;
  receivedAt: string;
  supersedesObservationId: string | null;
}

export interface ChainHeadRecord extends ObservationRecord {
  versionCount: number;
}

export type IngestRejectCode =
  | 'OBSERVATION_ID_CONFLICT'
  | 'BROKEN_CHAIN_REFERENCE'
  | 'TYPE_MISMATCH'
  | 'UNIT_MISMATCH'
  | 'STALE_CHAIN_HEAD';

export type RepoIngestOutcome =
  | { status: 'created' | 'corrected' | 'duplicate'; record: ObservationRecord }
  | {
      status: 'rejected';
      code: IngestRejectCode;
      message: string;
      /** 仅 STALE_CHAIN_HEAD：写入时刻的当前链头 */
      currentHeadObservationId: string | null;
    };

export interface IngestItemInput {
  stationId: string;
  observationId: string;
  type: ObservationType;
  value: number;
  unit: string;
  collectedAt: Date;
  receivedAt: Date;
  supersedesObservationId: string | null;
  /** 乐观并发：非 null 时仅当链头等于该值才推进，否则 STALE_CHAIN_HEAD */
  expectedHeadObservationId: string | null;
  batchId: string | null;
}

export interface WindowFilter {
  stationId: string;
  from: Date | null;
  to: Date | null;
  type: ObservationType | null;
  after: { collectedAt: Date; seq: bigint } | null;
  take: number;
}

interface LockedChainHead {
  headObservationId: string;
  type: ObservationType;
  unit: string;
}

const MAX_UNIQUE_RETRY = 3;

function mapObservation(o: Observation): ObservationRecord {
  return {
    seq: o.seq.toString(),
    stationId: o.stationId,
    observationId: o.observationId,
    chainRootObservationId: o.chainRootObservationId,
    type: o.type,
    value: Number(o.value.toString()),
    unit: o.unit,
    collectedAt: o.collectedAt.toISOString(),
    receivedAt: o.receivedAt.toISOString(),
    supersedesObservationId: o.supersedesObservationId,
  };
}

function mapChainHead(h: ObservationChainHead): ChainHeadRecord {
  return {
    seq: h.headObservationSeq.toString(),
    stationId: h.stationId,
    observationId: h.headObservationId,
    chainRootObservationId: h.chainRootObservationId,
    type: h.type,
    value: Number(h.value.toString()),
    unit: h.unit,
    collectedAt: h.collectedAt.toISOString(),
    receivedAt: h.receivedAt.toISOString(),
    supersedesObservationId: h.supersedesObservationId,
    versionCount: h.versionCount,
  };
}

/**
 * 已登记批次（断点 token）。
 * results 为首次处理的逐条结果（JSON），用于同载荷重投时的回放。
 */
export interface StoredBatch {
  stationId: string;
  batchId: string;
  itemCount: number;
  requestHash: string;
  results: unknown;
  acceptedAt: string;
}

function mapBatch(b: IngestBatch): StoredBatch {
  return {
    stationId: b.stationId,
    batchId: b.batchId,
    itemCount: b.itemCount,
    requestHash: b.requestHash,
    results: b.results,
    acceptedAt: b.acceptedAt.toISOString(),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/**
 * 观测数据的唯一数据库访问入口（repository 层）。
 *
 * 写入语义：
 * - 原始观测只追加（append-only），唯一键 (stationId, observationId) 提供幂等；
 * - 更正通过 SELECT ... FOR UPDATE 锁定链头行串行化，晚到的更正被线性化到新链头之后，
 *   叠加 (stationId, supersedesObservationId) 唯一索引兜底，并发下只形成一条确定的有效链；
 * - 每条记录独立事务：批次内单条失败不影响其他条目（非整批原子）。
 */
@Injectable()
export class ObservationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** 查询已登记的批次断点 token */
  async findBatch(stationId: string, batchId: string): Promise<StoredBatch | null> {
    const batch = await this.prisma.ingestBatch.findUnique({
      where: { stationId_batchId: { stationId, batchId } },
    });
    return batch ? mapBatch(batch) : null;
  }

  /**
   * 登记批次并存储首次逐条结果。
   * @returns true=登记成功；false=并发下已被其他请求抢先登记（调用方重读以回放/判冲突）
   */
  async storeBatch(
    stationId: string,
    batchId: string,
    itemCount: number,
    requestHash: string,
    results: unknown,
  ): Promise<boolean> {
    try {
      await this.prisma.ingestBatch.create({
        data: {
          stationId,
          batchId,
          itemCount,
          requestHash,
          results: results as Prisma.InputJsonValue,
        },
      });
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) {
        return false;
      }
      throw err;
    }
  }

  async ingestOne(input: IngestItemInput): Promise<RepoIngestOutcome> {
    let attempt = 0;
    for (;;) {
      try {
        return await this.prisma.$transaction((tx) => this.ingestTx(tx, input), {
          maxWait: 5_000,
          timeout: 10_000,
        });
      } catch (err) {
        // 并发下唯一索引冲突（如并发重复写入同一 observationId）：回滚后重读，按 duplicate/conflict 收场
        if (isUniqueViolation(err) && attempt < MAX_UNIQUE_RETRY) {
          attempt += 1;
          continue;
        }
        throw err;
      }
    }
  }

  private async ingestTx(
    tx: Prisma.TransactionClient,
    input: IngestItemInput,
  ): Promise<RepoIngestOutcome> {
    const existing = await tx.observation.findUnique({
      where: {
        observation_id_unique: { stationId: input.stationId, observationId: input.observationId },
      },
    });

    if (existing) {
      if (this.matchesPayload(existing, input) && (await this.sameChain(tx, input, existing))) {
        return { status: 'duplicate', record: mapObservation(existing) };
      }
      return {
        status: 'rejected',
        code: 'OBSERVATION_ID_CONFLICT',
        message: `observation '${input.observationId}' already exists with a different payload; raw observations are immutable`,
        currentHeadObservationId: null,
      };
    }

    let chainRoot = input.observationId;
    let effectiveSupersedes: string | null = null;
    let head: LockedChainHead | null = null;

    if (input.supersedesObservationId !== null) {
      const target = await tx.observation.findUnique({
        where: {
          observation_id_unique: {
            stationId: input.stationId,
            observationId: input.supersedesObservationId,
          },
        },
      });
      if (!target) {
        return {
          status: 'rejected',
          code: 'BROKEN_CHAIN_REFERENCE',
          message: `supersedesObservationId '${input.supersedesObservationId}' does not exist on station '${input.stationId}'`,
          currentHeadObservationId: null,
        };
      }
      chainRoot = target.chainRootObservationId;
      head = await this.lockChainHead(tx, input.stationId, chainRoot);
      if (!head) {
        throw new Error(`chain head row missing for chain '${chainRoot}'`);
      }
      // 乐观并发 CAS：声明了 expectedHead 就必须精确匹配当前链头，否则拒绝并回传当前链头——
      // 绝不按拿锁的偶然顺序把请求偷偷改写到别的版本之后
      if (
        input.expectedHeadObservationId !== null &&
        head.headObservationId !== input.expectedHeadObservationId
      ) {
        return {
          status: 'rejected',
          code: 'STALE_CHAIN_HEAD',
          message: `chain '${chainRoot}' head is '${head.headObservationId}', but request expected '${input.expectedHeadObservationId}'; retry with expectedHeadObservationId='${head.headObservationId}'`,
          currentHeadObservationId: head.headObservationId,
        };
      }
      if (head.type !== input.type) {
        return {
          status: 'rejected',
          code: 'TYPE_MISMATCH',
          message: `chain '${chainRoot}' has type ${head.type}, got ${input.type}`,
          currentHeadObservationId: null,
        };
      }
      if (head.unit !== input.unit) {
        return {
          status: 'rejected',
          code: 'UNIT_MISMATCH',
          message: `chain '${chainRoot}' uses unit '${head.unit}', got '${input.unit}'`,
          currentHeadObservationId: null,
        };
      }
      // 并发更正在此串行化：后到者指向当前链头，保证只形成一条有效链
      effectiveSupersedes = head.headObservationId;
    }

    const created = await tx.observation.create({
      data: {
        stationId: input.stationId,
        observationId: input.observationId,
        chainRootObservationId: chainRoot,
        type: input.type,
        value: new Prisma.Decimal(input.value),
        unit: input.unit,
        collectedAt: input.collectedAt,
        receivedAt: input.receivedAt,
        supersedesObservationId: effectiveSupersedes,
        batchId: input.batchId,
      },
    });

    if (head) {
      await tx.observationChainHead.update({
        where: {
          stationId_chainRootObservationId: {
            stationId: input.stationId,
            chainRootObservationId: chainRoot,
          },
        },
        data: {
          headObservationSeq: created.seq,
          headObservationId: created.observationId,
          value: created.value,
          unit: created.unit,
          collectedAt: created.collectedAt,
          receivedAt: created.receivedAt,
          supersedesObservationId: created.supersedesObservationId,
          versionCount: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      return { status: 'corrected', record: mapObservation(created) };
    }

    await tx.observationChainHead.create({
      data: {
        stationId: input.stationId,
        chainRootObservationId: chainRoot,
        headObservationSeq: created.seq,
        headObservationId: created.observationId,
        type: created.type,
        value: created.value,
        unit: created.unit,
        collectedAt: created.collectedAt,
        receivedAt: created.receivedAt,
        supersedesObservationId: null,
        versionCount: 1,
        updatedAt: new Date(),
      },
    });
    return { status: 'created', record: mapObservation(created) };
  }

  /** 幂等判定：除 observationId/更正链归属外，业务载荷必须逐字段一致 */
  private matchesPayload(existing: Observation, input: IngestItemInput): boolean {
    return (
      existing.type === input.type &&
      existing.unit === input.unit &&
      Number(existing.value.toString()) === input.value &&
      existing.collectedAt.getTime() === input.collectedAt.getTime() &&
      existing.receivedAt.getTime() === input.receivedAt.getTime()
    );
  }

  /**
   * 重放的更正请求，其 supersedesObservationId 可能因线性化与落库值不同：
   * 只要指向同一条链，即视为同一逻辑请求的幂等重放。
   */
  private async sameChain(
    tx: Prisma.TransactionClient,
    input: IngestItemInput,
    existing: Observation,
  ): Promise<boolean> {
    if (input.supersedesObservationId === null) {
      return existing.supersedesObservationId === null;
    }
    if (existing.supersedesObservationId === input.supersedesObservationId) {
      return true;
    }
    const target = await tx.observation.findUnique({
      where: {
        observation_id_unique: {
          stationId: input.stationId,
          observationId: input.supersedesObservationId,
        },
      },
    });
    return target !== null && target.chainRootObservationId === existing.chainRootObservationId;
  }

  /** 锁定链头行（FOR UPDATE），串行化同一链上的并发更正 */
  private async lockChainHead(
    tx: Prisma.TransactionClient,
    stationId: string,
    chainRoot: string,
  ): Promise<LockedChainHead | null> {
    const rows = await tx.$queryRaw<LockedChainHead[]>(Prisma.sql`
      SELECT "head_observation_id" AS "headObservationId", "type", "unit"
      FROM "observation_chain_heads"
      WHERE "station_id" = ${stationId} AND "chain_root_observation_id" = ${chainRoot}
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  // ---------------- 查询 ----------------

  /** 时间窗：默认视图，仅每条链的最新有效版本（keyset 分页） */
  async findWindowEffective(filter: WindowFilter): Promise<ChainHeadRecord[]> {
    const rows = await this.prisma.observationChainHead.findMany({
      where: this.headWindowWhere(filter),
      orderBy: [{ collectedAt: 'asc' }, { headObservationSeq: 'asc' }],
      take: filter.take,
    });
    return rows.map(mapChainHead);
  }

  /** 时间窗：完整历史视图，含被更正的旧版本（keyset 分页） */
  async findWindowAll(filter: WindowFilter): Promise<ObservationRecord[]> {
    const rows = await this.prisma.observation.findMany({
      where: this.observationWindowWhere(filter),
      orderBy: [{ collectedAt: 'asc' }, { seq: 'asc' }],
      take: filter.take,
    });
    return rows.map(mapObservation);
  }

  /** 站点某类型的当前值：最新有效版本中按 (collectedAt, seq) 最大者 */
  async findCurrentByType(
    stationId: string,
    type: ObservationType,
  ): Promise<ChainHeadRecord | null> {
    const row = await this.prisma.observationChainHead.findFirst({
      where: { stationId, type },
      orderBy: [{ collectedAt: 'desc' }, { headObservationSeq: 'desc' }],
    });
    return row ? mapChainHead(row) : null;
  }

  /**
   * 累计聚合数据源：窗口内全部 RAINFALL 链的有效版本（链头），按 (collectedAt, seq) 升序。
   * 只读链头投影：被更正的旧版本永远不会进入结果，重放/重复写入也不会产生额外行 → 不会重复累计。
   */
  async findEffectiveRainfallWindow(
    stationId: string,
    from: Date | null,
    to: Date | null,
  ): Promise<ChainHeadRecord[]> {
    const and: Prisma.ObservationChainHeadWhereInput[] = [
      { stationId },
      { type: ObservationType.RAINFALL },
    ];
    if (from) {
      and.push({ collectedAt: { gte: from } });
    }
    if (to) {
      and.push({ collectedAt: { lt: to } });
    }
    const rows = await this.prisma.observationChainHead.findMany({
      where: { AND: and },
      orderBy: [{ collectedAt: 'asc' }, { headObservationSeq: 'asc' }],
    });
    return rows.map(mapChainHead);
  }

  /** 某逻辑观测（链）的当前有效版本 */
  async findEffectiveByObservationId(
    stationId: string,
    observationId: string,
  ): Promise<ChainHeadRecord | null> {
    const obs = await this.prisma.observation.findUnique({
      where: { observation_id_unique: { stationId, observationId } },
    });
    if (!obs) {
      return null;
    }
    const head = await this.prisma.observationChainHead.findUnique({
      where: {
        stationId_chainRootObservationId: {
          stationId,
          chainRootObservationId: obs.chainRootObservationId,
        },
      },
    });
    return head ? mapChainHead(head) : null;
  }

  /** 完整校正链历史（按摄入顺序 = 链序升序） */
  async findChainHistory(
    stationId: string,
    observationId: string,
  ): Promise<{ chainRoot: string; head: ChainHeadRecord; versions: ObservationRecord[] } | null> {
    const obs = await this.prisma.observation.findUnique({
      where: { observation_id_unique: { stationId, observationId } },
    });
    if (!obs) {
      return null;
    }
    const [head, versions] = await Promise.all([
      this.prisma.observationChainHead.findUnique({
        where: {
          stationId_chainRootObservationId: {
            stationId,
            chainRootObservationId: obs.chainRootObservationId,
          },
        },
      }),
      this.prisma.observation.findMany({
        where: { stationId, chainRootObservationId: obs.chainRootObservationId },
        orderBy: { seq: 'asc' },
      }),
    ]);
    if (!head) {
      throw new Error(`chain head row missing for chain '${obs.chainRootObservationId}'`);
    }
    return {
      chainRoot: obs.chainRootObservationId,
      head: mapChainHead(head),
      versions: versions.map(mapObservation),
    };
  }

  private observationWindowWhere(filter: WindowFilter): Prisma.ObservationWhereInput {
    const and: Prisma.ObservationWhereInput[] = [{ stationId: filter.stationId }];
    if (filter.from) {
      and.push({ collectedAt: { gte: filter.from } });
    }
    if (filter.to) {
      and.push({ collectedAt: { lt: filter.to } });
    }
    if (filter.type) {
      and.push({ type: filter.type });
    }
    if (filter.after) {
      and.push({
        OR: [
          { collectedAt: { gt: filter.after.collectedAt } },
          { collectedAt: filter.after.collectedAt, seq: { gt: filter.after.seq } },
        ],
      });
    }
    return { AND: and };
  }

  private headWindowWhere(filter: WindowFilter): Prisma.ObservationChainHeadWhereInput {
    const and: Prisma.ObservationChainHeadWhereInput[] = [{ stationId: filter.stationId }];
    if (filter.from) {
      and.push({ collectedAt: { gte: filter.from } });
    }
    if (filter.to) {
      and.push({ collectedAt: { lt: filter.to } });
    }
    if (filter.type) {
      and.push({ type: filter.type });
    }
    if (filter.after) {
      and.push({
        OR: [
          { collectedAt: { gt: filter.after.collectedAt } },
          { collectedAt: filter.after.collectedAt, headObservationSeq: { gt: filter.after.seq } },
        ],
      });
    }
    return { AND: and };
  }
}
