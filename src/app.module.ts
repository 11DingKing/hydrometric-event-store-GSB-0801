import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module';
import { StationsModule } from './stations/stations.module';
import { ObservationsModule } from './observations/observations.module';
import { AggregatesModule } from './aggregates/aggregates.module';

@Module({
  imports: [PrismaModule, StationsModule, ObservationsModule, AggregatesModule],
})
export class AppModule {}
