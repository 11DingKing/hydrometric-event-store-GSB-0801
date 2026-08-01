-- CreateEnum
CREATE TYPE "MeasurementType" AS ENUM ('RAINFALL', 'WATER_LEVEL');

-- CreateTable
CREATE TABLE "stations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "observations" (
    "seq" BIGSERIAL NOT NULL,
    "observationId" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "collectedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "value" DECIMAL(20,6) NOT NULL,
    "unit" TEXT NOT NULL,
    "measurementType" "MeasurementType" NOT NULL,
    "correctsObservationId" TEXT,
    "supersededBy" TEXT,
    "resumeToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "observations_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE UNIQUE INDEX "observations_stationId_observationId_key" ON "observations"("stationId", "observationId");

-- CreateIndex
CREATE UNIQUE INDEX "observations_stationId_correctsObservationId_key" ON "observations"("stationId", "correctsObservationId");

-- CreateIndex
CREATE INDEX "observations_stationId_collectedAt_seq_idx" ON "observations"("stationId", "collectedAt", "seq");

-- CreateIndex
CREATE INDEX "observations_stationId_supersededBy_collectedAt_seq_idx" ON "observations"("stationId", "supersededBy", "collectedAt", "seq");

-- AddForeignKey
ALTER TABLE "observations" ADD CONSTRAINT "observations_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "stations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
