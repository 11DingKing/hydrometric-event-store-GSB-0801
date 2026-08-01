import { Module } from '@nestjs/common';
import { ObservationsModule } from '../observations/observations.module';
import { StationsModule } from '../stations/stations.module';
import { AggregatesController } from './aggregates.controller';
import { AggregatesService } from './aggregates.service';

@Module({
  imports: [StationsModule, ObservationsModule],
  controllers: [AggregatesController],
  providers: [AggregatesService],
})
export class AggregatesModule {}
