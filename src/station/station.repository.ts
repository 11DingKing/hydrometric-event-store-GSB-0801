import { Injectable } from '@nestjs/common';
import { Station, StationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class StationRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: {
    id: string;
    name?: string;
    type: StationType;
    description?: string;
  }): Promise<Station> {
    return this.prisma.station.create({ data });
  }

  findById(id: string): Promise<Station | null> {
    return this.prisma.station.findUnique({ where: { id } });
  }

  findAll(): Promise<Station[]> {
    return this.prisma.station.findMany({ orderBy: { id: 'asc' } });
  }

  async exists(id: string): Promise<boolean> {
    const row: Pick<Station, 'id'> | null = await this.prisma.station.findUnique({
      where: { id },
      select: { id: true },
    });
    return row !== null;
  }
}
