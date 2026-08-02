import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { StationModule } from './station/station.module';
import { ObservationModule } from './observation/observation.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    StationModule,
    ObservationModule,
  ],
})
export class AppModule {}
