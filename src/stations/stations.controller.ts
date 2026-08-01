import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { StationsService } from './stations.service';
import { CreateStationDto } from './dto/create-station.dto';
import { StationResponseDto } from './dto/station-response.dto';

@ApiTags('stations')
@Controller({ path: 'stations', version: '1' })
export class StationsController {
  constructor(private readonly service: StationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '创建站点' })
  @ApiResponse({ status: HttpStatus.CREATED, type: StationResponseDto })
  async create(@Body() dto: CreateStationDto): Promise<StationResponseDto> {
    return this.service.create(dto);
  }

  @Get()
  @ApiOperation({ summary: '列出全部站点' })
  @ApiResponse({ status: HttpStatus.OK, type: [StationResponseDto] })
  async findAll(): Promise<StationResponseDto[]> {
    return this.service.findAll();
  }

  @Get(':stationId')
  @ApiOperation({ summary: '按 ID 查询站点' })
  @ApiResponse({ status: HttpStatus.OK, type: StationResponseDto })
  async findOne(@Param('stationId') stationId: string): Promise<StationResponseDto> {
    return this.service.findOne(stationId);
  }
}
