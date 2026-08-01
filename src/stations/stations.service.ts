import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { StationsRepository } from './stations.repository';
import { CreateStationDto } from './dto/create-station.dto';
import { StationResponseDto } from './dto/station-response.dto';

@Injectable()
export class StationsService {
  constructor(private readonly repository: StationsRepository) {}

  async create(dto: CreateStationDto): Promise<StationResponseDto> {
    const existing = await this.repository.findById(dto.stationId);
    if (existing) {
      throw new ConflictException(`Station '${dto.stationId}' already exists`);
    }
    try {
      const station = await this.repository.create({ id: dto.stationId, name: dto.name ?? null });
      return StationResponseDto.fromPrisma(station);
    } catch (error) {
      if (this.repository.isUniqueConstraintViolation(error)) {
        throw new ConflictException(`Station '${dto.stationId}' already exists`);
      }
      throw error;
    }
  }

  async findOne(stationId: string): Promise<StationResponseDto> {
    const station = await this.repository.findById(stationId);
    if (!station) {
      throw new NotFoundException(`Station '${stationId}' not found`);
    }
    return StationResponseDto.fromPrisma(station);
  }

  async findAll(): Promise<StationResponseDto[]> {
    const stations = await this.repository.findMany();
    return stations.map((station) => StationResponseDto.fromPrisma(station));
  }

  async exists(stationId: string): Promise<boolean> {
    return (await this.repository.findById(stationId)) !== null;
  }
}
