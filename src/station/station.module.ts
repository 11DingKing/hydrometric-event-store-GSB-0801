import { Module } from '@nestjs/common';
import { StationController } from './station.controller';
import { StationRepository } from './station.repository';
import { StationService } from './station.service';

@Module({
  controllers: [StationController],
  providers: [StationService, StationRepository],
  exports: [StationService, StationRepository],
})
export class StationModule {}
