import { Injectable } from "@nestjs/common";
import { BatchStatus, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { withRetry } from "../common/retry";
import type { BatchWriteResponseDto } from "./dto/batch-write-response.dto";

export interface BatchRequestRecord {
  payloadHash: string;
  status: BatchStatus;
  result: BatchWriteResponseDto | null;
  acceptedCount: number;
  rejectedCount: number;
  createdAt: Date;
}

@Injectable()
export class BatchRequestsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async find(
    stationId: string,
    batchId: string,
  ): Promise<BatchRequestRecord | null> {
    const row = await withRetry(() =>
      this.prisma.batchRequest.findUnique({
        where: { stationId_batchId: { stationId, batchId } },
        select: {
          payloadHash: true,
          status: true,
          result: true,
          acceptedCount: true,
          rejectedCount: true,
          createdAt: true,
        },
      }),
    );
    if (row === null) {
      return null;
    }
    return {
      payloadHash: row.payloadHash,
      status: row.status,
      result: row.result as unknown as BatchWriteResponseDto | null,
      acceptedCount: row.acceptedCount,
      rejectedCount: row.rejectedCount,
      createdAt: row.createdAt,
    };
  }

  async claim(
    stationId: string,
    batchId: string,
    payloadHash: string,
  ): Promise<"claimed" | "exists"> {
    try {
      await withRetry(() =>
        this.prisma.batchRequest.create({
          data: {
            stationId,
            batchId,
            payloadHash,
            status: BatchStatus.PROCESSING,
          },
        }),
      );
      return "claimed";
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return "exists";
      }
      throw error;
    }
  }

  async complete(
    stationId: string,
    batchId: string,
    result: BatchWriteResponseDto,
    acceptedCount: number,
    rejectedCount: number,
  ): Promise<void> {
    await withRetry(() =>
      this.prisma.batchRequest.update({
        where: { stationId_batchId: { stationId, batchId } },
        data: {
          status: BatchStatus.COMPLETED,
          result: result as unknown as Prisma.InputJsonValue,
          acceptedCount,
          rejectedCount,
          completedAt: new Date(),
        },
      }),
    );
  }
}
