import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module';
import { StationsModule } from './stations/stations.module';
import { ObservationsModule } from './observations/observations.module';

@Module({
  imports: [PrismaModule, StationsModule, ObservationsModule],
})
export class AppModule {}
