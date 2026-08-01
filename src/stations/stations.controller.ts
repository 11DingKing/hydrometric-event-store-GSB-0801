import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CreateStationDto, StationDto } from './dto/station.dto';
import { StationsService } from './stations.service';

@ApiTags('stations')
@Controller('stations')
export class StationsController {
  constructor(private readonly stations: StationsService) {}

  @Post()
  @ApiOperation({ summary: '创建站点' })
  @ApiResponse({ status: 201, type: StationDto })
  @ApiResponse({ status: 409, description: '站点已存在' })
  create(@Body() dto: CreateStationDto): Promise<StationDto> {
    return this.stations.create(dto);
  }

  @Get()
  @ApiOperation({ summary: '站点列表' })
  @ApiResponse({ status: 200, type: [StationDto] })
  findAll(): Promise<StationDto[]> {
    return this.stations.findAll();
  }

  @Get(':stationId')
  @ApiOperation({ summary: '站点详情' })
  @ApiResponse({ status: 200, type: StationDto })
  @ApiResponse({ status: 404, description: '站点不存在' })
  findOne(@Param('stationId') stationId: string): Promise<StationDto> {
    return this.stations.findOne(stationId);
  }
}
