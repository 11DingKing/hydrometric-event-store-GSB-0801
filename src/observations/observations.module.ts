import { Module } from '@nestjs/common';
import { StationsModule } from '../stations/stations.module';
import { ObservationsController } from './observations.controller';
import { ObservationsService } from './observations.service';
import { ObservationsRepository } from './observations.repository';

@Module({
  imports: [StationsModule],
  controllers: [ObservationsController],
  providers: [ObservationsService, ObservationsRepository],
})
export class ObservationsModule {}
