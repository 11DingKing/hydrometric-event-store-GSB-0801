import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Station } from '@prisma/client';
import { StationsRepository } from './stations.repository';
import { CreateStationDto } from './dto/create-station.dto';

@Injectable()
export class StationsService {
  constructor(private readonly repository: StationsRepository) {}

  async create(dto: CreateStationDto): Promise<Station> {
    try {
      return await this.repository.create({
        id: dto.id,
        name: dto.name,
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(`Station "${dto.id}" already exists`);
      }
      throw error;
    }
  }

  findAll(): Promise<Station[]> {
    return this.repository.findMany();
  }

  async findOne(id: string): Promise<Station> {
    const station = await this.repository.findById(id);
    if (station === null) {
      throw new NotFoundException(`Station "${id}" not found`);
    }
    return station;
  }
}
