import { Module } from '@nestjs/common';
import { StationsModule } from '../stations/stations.module';
import { ObservationsController } from './observations.controller';
import { ObservationsRepository } from './observations.repository';
import { ObservationsService } from './observations.service';

@Module({
  imports: [StationsModule],
  controllers: [ObservationsController],
  providers: [ObservationsService, ObservationsRepository],
})
export class ObservationsModule {}
