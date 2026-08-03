import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class StationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: { id: string; name?: string | null }): Promise<{ id: string; name: string | null; createdAt: Date; updatedAt: Date }> {
    return this.prisma.station.create({
      data: { id: data.id, name: data.name ?? null },
      select: { id: true, name: true, createdAt: true, updatedAt: true },
    });
  }

  findById(id: string): Promise<{ id: string; name: string | null; createdAt: Date; updatedAt: Date } | null> {
    return this.prisma.station.findUnique({
      where: { id },
      select: { id: true, name: true, createdAt: true, updatedAt: true },
    });
  }

  findMany(): Promise<Array<{ id: string; name: string | null; createdAt: Date; updatedAt: Date }>> {
    return this.prisma.station.findMany({
      select: { id: true, name: true, createdAt: true, updatedAt: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  isUniqueConstraintViolation(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
  }
}
