-- CreateEnum
CREATE TYPE "StationType" AS ENUM ('RAINFALL', 'WATER_LEVEL');

-- CreateTable
CREATE TABLE "stations" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "type" "StationType" NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "observations" (
    "id" BIGSERIAL NOT NULL,
    "obs_id" TEXT NOT NULL,
    "station_id" TEXT NOT NULL,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL,
    "value" DECIMAL(18,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "breakpoint_token" TEXT,
    "corrects_id" BIGINT,
    "root_id" BIGINT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "observations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "observations_station_id_collected_at_idx" ON "observations"("station_id", "collected_at");

-- CreateIndex
CREATE INDEX "observations_station_id_root_id_version_idx" ON "observations"("station_id", "root_id", "version");

-- CreateIndex
CREATE INDEX "observations_station_id_received_at_idx" ON "observations"("station_id", "received_at");

-- CreateIndex
CREATE INDEX "observations_station_id_breakpoint_token_idx" ON "observations"("station_id", "breakpoint_token");

-- CreateIndex
CREATE UNIQUE INDEX "obs_station_obsid_uniq" ON "observations"("station_id", "obs_id");

-- AddForeignKey
ALTER TABLE "observations" ADD CONSTRAINT "observations_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "observations" ADD CONSTRAINT "observations_corrects_id_fkey" FOREIGN KEY ("corrects_id") REFERENCES "observations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
