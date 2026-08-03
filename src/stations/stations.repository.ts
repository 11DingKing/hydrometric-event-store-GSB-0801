import { Injectable } from '@nestjs/common';
import { Prisma, Station } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * All Station database access flows through here. No SQL or Prisma calls for
 * stations exist outside this repository.
 */
@Injectable()
export class StationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: Prisma.StationCreateInput): Promise<Station> {
    return this.prisma.station.create({ data });
  }

  findById(id: string): Promise<Station | null> {
    return this.prisma.station.findUnique({ where: { id } });
  }

  findMany(): Promise<Station[]> {
    return this.prisma.station.findMany({ orderBy: { id: 'asc' } });
  }
}
