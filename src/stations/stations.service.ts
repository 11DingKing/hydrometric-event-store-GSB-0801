import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CreateStationDto, StationDto } from './dto/station.dto';
import { StationsRepository } from './stations.repository';

@Injectable()
export class StationsService {
  constructor(private readonly stations: StationsRepository) {}

  async create(dto: CreateStationDto): Promise<StationDto> {
    const created = await this.stations.create(dto.id, dto.name);
    if (!created) {
      throw new ConflictException(`station '${dto.id}' already exists`);
    }
    return created;
  }

  async findAll(): Promise<StationDto[]> {
    return this.stations.findAll();
  }

  async findOne(id: string): Promise<StationDto> {
    const station = await this.stations.findById(id);
    if (!station) {
      throw new NotFoundException(`station '${id}' not found`);
    }
    return station;
  }
}
