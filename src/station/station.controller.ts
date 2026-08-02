import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Station } from '@prisma/client';
import { CreateStationDto } from './dto/create-station.dto';
import { StationService } from './station.service';

@ApiTags('stations')
@Controller('stations')
export class StationController {
  constructor(private readonly service: StationService) {}

  @Post()
  @ApiOperation({ summary: 'Register a hydrometric station' })
  @ApiResponse({ status: 201, description: 'Station created' })
  @ApiResponse({ status: 409, description: 'Station already exists' })
  create(@Body() dto: CreateStationDto): Promise<Station> {
    return this.service.create(dto);
  }

  @Get()
  @ApiOperation({ summary: 'List all stations' })
  list(): Promise<Station[]> {
    return this.service.findAll();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a station by id' })
  @ApiResponse({ status: 404, description: 'Station not found' })
  get(@Param('id') id: string): Promise<Station> {
    return this.service.findById(id);
  }
}
