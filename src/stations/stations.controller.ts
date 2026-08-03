import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { StationsService } from './stations.service';
import { CreateStationDto } from './dto/create-station.dto';
import { StationEntity } from './entities/station.entity';

@ApiTags('stations')
@Controller('stations')
export class StationsController {
  constructor(private readonly service: StationsService) {}

  @Post()
  @ApiCreatedResponse({ type: StationEntity })
  async create(@Body() dto: CreateStationDto): Promise<StationEntity> {
    return StationEntity.fromModel(await this.service.create(dto));
  }

  @Get()
  @ApiOkResponse({ type: StationEntity, isArray: true })
  async findAll(): Promise<StationEntity[]> {
    const stations = await this.service.findAll();
    return stations.map((s) => StationEntity.fromModel(s));
  }

  @Get(':id')
  @ApiOkResponse({ type: StationEntity })
  async findOne(@Param('id') id: string): Promise<StationEntity> {
    return StationEntity.fromModel(await this.service.findOne(id));
  }
}
