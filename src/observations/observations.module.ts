import { Module } from '@nestjs/common';
import { ObservationsController } from './observations.controller';
import { ObservationsService } from './observations.service';
import { ObservationsRepository } from './observations.repository';
import { StationsModule } from '../stations/stations.module';

@Module({
  imports: [StationsModule],
  controllers: [ObservationsController],
  providers: [ObservationsService, ObservationsRepository],
})
export class ObservationsModule {}
