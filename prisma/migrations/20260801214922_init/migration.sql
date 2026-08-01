-- CreateTable
CREATE TABLE "stations" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "observations" (
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "station_id" TEXT NOT NULL,
    "observation_id" TEXT NOT NULL,
    "collected_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "value" DECIMAL(14,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "corrects_id" TEXT,
    "root_observation_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "observations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "observations_seq_key" ON "observations"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "observations_corrects_id_key" ON "observations"("corrects_id");

-- CreateIndex
CREATE INDEX "observations_station_collected_idx" ON "observations"("station_id", "collected_at");

-- CreateIndex
CREATE INDEX "observations_station_received_idx" ON "observations"("station_id", "received_at");

-- CreateIndex
CREATE INDEX "observations_station_unit_seq_idx" ON "observations"("station_id", "unit", "seq");

-- CreateIndex
CREATE INDEX "observations_station_root_version_idx" ON "observations"("station_id", "root_observation_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "observations_station_id_observation_id_key" ON "observations"("station_id", "observation_id");

-- AddForeignKey
ALTER TABLE "observations" ADD CONSTRAINT "observations_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "observations" ADD CONSTRAINT "observations_corrects_id_fkey" FOREIGN KEY ("corrects_id") REFERENCES "observations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
