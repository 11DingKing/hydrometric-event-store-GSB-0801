import { Module } from '@nestjs/common';
import { StationModule } from '../station/station.module';
import { ObservationController } from './observation.controller';
import { ObservationRepository } from './observation.repository';
import { ObservationService } from './observation.service';

@Module({
  imports: [StationModule],
  controllers: [ObservationController],
  providers: [ObservationService, ObservationRepository],
  exports: [ObservationService],
})
export class ObservationModule {}
