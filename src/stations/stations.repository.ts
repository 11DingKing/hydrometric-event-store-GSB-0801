import { Injectable } from '@nestjs/common';
import { Prisma, Station } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface StationRecord {
  id: string;
  name: string;
  createdAt: string;
}

function mapStation(s: Station): StationRecord {
  return { id: s.id, name: s.name, createdAt: s.createdAt.toISOString() };
}

// 所有站点相关的数据库访问只经过本 repository 层
@Injectable()
export class StationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** @returns 创建成功的记录；站点已存在时返回 null */
  async create(id: string, name: string): Promise<StationRecord | null> {
    try {
      const station = await this.prisma.station.create({ data: { id, name } });
      return mapStation(station);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return null;
      }
      throw err;
    }
  }

  async findById(id: string): Promise<StationRecord | null> {
    const station = await this.prisma.station.findUnique({ where: { id } });
    return station ? mapStation(station) : null;
  }

  async findAll(): Promise<StationRecord[]> {
    const stations = await this.prisma.station.findMany({ orderBy: { id: 'asc' } });
    return stations.map(mapStation);
  }
}
