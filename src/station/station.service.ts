import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Station } from '@prisma/client';
import { StationRepository } from './station.repository';
import { CreateStationDto } from './dto/create-station.dto';

@Injectable()
export class StationService {
  constructor(private readonly repository: StationRepository) {}

  async create(dto: CreateStationDto): Promise<Station> {
    if (await this.repository.exists(dto.id)) {
      throw new ConflictException(`Station '${dto.id}' already exists`);
    }
    return this.repository.create({
      id: dto.id,
      name: dto.name,
      type: dto.type,
      description: dto.description,
    });
  }

  async findById(id: string): Promise<Station> {
    const station = await this.repository.findById(id);
    if (!station) {
      throw new NotFoundException(`Station '${id}' not found`);
    }
    return station;
  }

  findAll(): Promise<Station[]> {
    return this.repository.findAll();
  }
}
