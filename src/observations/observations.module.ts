import { Module } from "@nestjs/common";
import { StationsModule } from "../stations/stations.module";
import { ObservationsController } from "./observations.controller";
import { ObservationsService } from "./observations.service";
import { ObservationsRepository } from "./observations.repository";
import { BatchRequestsRepository } from "./batch-requests.repository";

@Module({
  imports: [StationsModule],
  controllers: [ObservationsController],
  providers: [
    ObservationsService,
    ObservationsRepository,
    BatchRequestsRepository,
  ],
})
export class ObservationsModule {}
