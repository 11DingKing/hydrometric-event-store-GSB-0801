import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { withRetry } from "../common/retry";
import type { ObservationWithRelations } from "./dto/observation-response.dto";

export interface WriteObservationInput {
  observationId: string;
  collectedAt: Date;
  receivedAt: Date;
  value: string;
  unit: string;
  correctsObservationId?: string;
  expectedHeadObservationId?: string;
}

export interface ChainHeadInfo {
  observationId: string;
  version: number;
  value: string;
  unit: string;
}

export type WriteObservationStatus =
  | "created"
  | "corrected"
  | "duplicate"
  | "stale_chain_head"
  | "broken_chain"
  | "error";

export type WriteObservationResult =
  | { status: "created" | "corrected"; record: ObservationWithRelations }
  | { status: "duplicate" | "broken_chain" }
  | { status: "stale_chain_head"; currentHead: ChainHeadInfo }
  | { status: "error"; error: string };

const OBSERVATION_INCLUDE = {
  corrects: { select: { observationId: true } },
  successor: { select: { id: true } },
} as const;

@Injectable()
export class ObservationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async writeOne(
    stationId: string,
    input: WriteObservationInput,
  ): Promise<WriteObservationResult> {
    const duplicate = await withRetry(() =>
      this.prisma.observation.findUnique({
        where: {
          observations_station_observation_key: {
            stationId,
            observationId: input.observationId,
          },
        },
        select: { id: true },
      }),
    );
    if (duplicate) {
      return { status: "duplicate" };
    }

    if (
      input.correctsObservationId !== undefined &&
      input.correctsObservationId === input.observationId
    ) {
      return {
        status: "error",
        error: "An observation cannot correct itself",
      };
    }

    let correctsId: string | null = null;
    let rootObservationId = input.observationId;
    let version = 1;

    if (input.correctsObservationId !== undefined) {
      const correctsObservationId = input.correctsObservationId;
      const parent = await withRetry(() =>
        this.prisma.observation.findUnique({
          where: {
            observations_station_observation_key: {
              stationId,
              observationId: correctsObservationId,
            },
          },
          select: { id: true, rootObservationId: true },
        }),
      );
      if (!parent) {
        return { status: "broken_chain" };
      }

      const head = await this.findHeadByRoot(
        stationId,
        parent.rootObservationId,
      );
      if (head === null) {
        return { status: "broken_chain" };
      }

      if (correctsObservationId !== head.observationId) {
        return {
          status: "stale_chain_head",
          currentHead: this.toChainHeadInfo(head),
        };
      }
      if (
        input.expectedHeadObservationId !== undefined &&
        input.expectedHeadObservationId !== head.observationId
      ) {
        return {
          status: "stale_chain_head",
          currentHead: this.toChainHeadInfo(head),
        };
      }

      correctsId = head.id;
      rootObservationId = head.rootObservationId;
      version = head.version + 1;
    }

    try {
      const record = await withRetry(() =>
        this.prisma.observation.create({
          data: {
            id: randomUUID(),
            stationId,
            observationId: input.observationId,
            collectedAt: input.collectedAt,
            receivedAt: input.receivedAt,
            value: new Prisma.Decimal(input.value),
            unit: input.unit,
            correctsId,
            rootObservationId,
            version,
          },
          include: OBSERVATION_INCLUDE,
        }),
      );
      return { status: correctsId !== null ? "corrected" : "created", record };
    } catch (error) {
      if (this.isUniqueViolation(error, "corrects_id")) {
        const head = await this.findHeadByRoot(stationId, rootObservationId);
        if (head) {
          return {
            status: "stale_chain_head",
            currentHead: this.toChainHeadInfo(head),
          };
        }
        return {
          status: "stale_chain_head",
          currentHead: {
            observationId: "",
            version: 0,
            value: "",
            unit: input.unit,
          },
        };
      }
      if (this.isUniqueViolation(error, "observation_id")) {
        return { status: "duplicate" };
      }
      return { status: "error", error: this.errorMessage(error) };
    }
  }

  async findHeadByRoot(
    stationId: string,
    rootObservationId: string,
  ): Promise<ObservationWithRelations | null> {
    return withRetry(() =>
      this.prisma.observation.findFirst({
        where: { stationId, rootObservationId, successor: null },
        include: OBSERVATION_INCLUDE,
        orderBy: { version: "desc" },
      }),
    );
  }

  private toChainHeadInfo(record: ObservationWithRelations): ChainHeadInfo {
    return {
      observationId: record.observationId,
      version: record.version,
      value: record.value.toFixed(4),
      unit: record.unit,
    };
  }

  async findPage(args: {
    stationId?: string;
    fromCollectedAt?: Date;
    toCollectedAt?: Date;
    unit?: string;
    afterSeq: bigint;
    take: number;
    includeHistory: boolean;
  }): Promise<ObservationWithRelations[]> {
    const where: Prisma.ObservationWhereInput = {
      seq: { gt: args.afterSeq },
    };
    if (args.stationId !== undefined) {
      where.stationId = args.stationId;
    }
    if (args.unit !== undefined) {
      where.unit = args.unit;
    }
    if (
      args.fromCollectedAt !== undefined ||
      args.toCollectedAt !== undefined
    ) {
      const range: Prisma.DateTimeFilter = {};
      if (args.fromCollectedAt !== undefined) {
        range.gte = args.fromCollectedAt;
      }
      if (args.toCollectedAt !== undefined) {
        range.lte = args.toCollectedAt;
      }
      where.collectedAt = range;
    }
    if (!args.includeHistory) {
      where.successor = null;
    }

    return withRetry(() =>
      this.prisma.observation.findMany({
        where,
        include: OBSERVATION_INCLUDE,
        orderBy: { seq: "asc" },
        take: args.take,
      }),
    );
  }

  async findHistory(
    stationId: string,
    observationId: string,
  ): Promise<{
    rootObservationId: string;
    versions: ObservationWithRelations[];
  } | null> {
    const target = await withRetry(() =>
      this.prisma.observation.findUnique({
        where: {
          observations_station_observation_key: { stationId, observationId },
        },
        select: { rootObservationId: true },
      }),
    );
    if (!target) {
      return null;
    }
    const versions = await withRetry(() =>
      this.prisma.observation.findMany({
        where: { stationId, rootObservationId: target.rootObservationId },
        include: OBSERVATION_INCLUDE,
        orderBy: [{ version: "asc" }, { seq: "asc" }],
      }),
    );
    return { rootObservationId: target.rootObservationId, versions };
  }

  async findLatestHeads(
    stationId: string,
    unit?: string,
  ): Promise<ObservationWithRelations[]> {
    return withRetry(() =>
      this.prisma.observation.findMany({
        where: { stationId, unit, successor: null },
        include: OBSERVATION_INCLUDE,
        orderBy: [{ unit: "asc" }, { collectedAt: "desc" }, { seq: "desc" }],
      }),
    );
  }

  async aggregateHeads(args: {
    stationId: string;
    unit: string;
    fromCollectedAt?: Date;
    toCollectedAt?: Date;
  }): Promise<{
    observations: ObservationWithRelations[];
    sum: Prisma.Decimal;
  }> {
    const where: Prisma.ObservationWhereInput = {
      stationId: args.stationId,
      unit: args.unit,
      successor: null,
    };
    if (
      args.fromCollectedAt !== undefined ||
      args.toCollectedAt !== undefined
    ) {
      const range: Prisma.DateTimeFilter = {};
      if (args.fromCollectedAt !== undefined) {
        range.gte = args.fromCollectedAt;
      }
      if (args.toCollectedAt !== undefined) {
        range.lte = args.toCollectedAt;
      }
      where.collectedAt = range;
    }
    const observations = await withRetry(() =>
      this.prisma.observation.findMany({
        where,
        include: OBSERVATION_INCLUDE,
        orderBy: [{ collectedAt: "asc" }, { seq: "asc" }],
      }),
    );
    let sum = new Prisma.Decimal(0);
    for (const observation of observations) {
      sum = sum.add(observation.value);
    }
    return { observations, sum };
  }

  private isUniqueViolation(error: unknown, column: string): boolean {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2002"
    ) {
      return false;
    }
    const target = error.meta?.["target"];
    if (Array.isArray(target)) {
      return target.some(
        (value) => typeof value === "string" && value.includes(column),
      );
    }
    if (typeof target === "string") {
      return target.includes(column);
    }
    return false;
  }

  private errorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return "Unknown error";
  }
}
