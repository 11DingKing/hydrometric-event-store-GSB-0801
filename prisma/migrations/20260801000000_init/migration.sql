-- CreateEnum
CREATE TYPE "ObservationType" AS ENUM ('RAINFALL', 'WATER_LEVEL');

-- CreateTable
CREATE TABLE "stations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "observations" (
    "seq" BIGSERIAL NOT NULL,
    "station_id" TEXT NOT NULL,
    "observation_id" TEXT NOT NULL,
    "chain_root_observation_id" TEXT NOT NULL,
    "type" "ObservationType" NOT NULL,
    "value" DECIMAL(14,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL,
    "supersedes_observation_id" TEXT,
    "batch_id" TEXT,
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "observations_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "observation_chain_heads" (
    "station_id" TEXT NOT NULL,
    "chain_root_observation_id" TEXT NOT NULL,
    "head_observation_seq" BIGINT NOT NULL,
    "head_observation_id" TEXT NOT NULL,
    "type" "ObservationType" NOT NULL,
    "value" DECIMAL(14,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL,
    "supersedes_observation_id" TEXT,
    "version_count" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "observation_chain_heads_pkey" PRIMARY KEY ("station_id", "chain_root_observation_id")
);

-- CreateTable
CREATE TABLE "ingest_batches" (
    "station_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "item_count" INTEGER NOT NULL,
    "accepted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingest_batches_pkey" PRIMARY KEY ("station_id", "batch_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "observation_id_unique" ON "observations"("station_id", "observation_id");

-- 同一条观测最多被一个后继版本直接更正（NULL 不参与唯一约束，普通观测不受影响）
CREATE UNIQUE INDEX "supersedes_unique" ON "observations"("station_id", "supersedes_observation_id");

-- CreateIndex
CREATE INDEX "observations_window_idx" ON "observations"("station_id", "collected_at", "seq");

-- CreateIndex
CREATE INDEX "observations_chain_idx" ON "observations"("station_id", "chain_root_observation_id");

-- CreateIndex
CREATE INDEX "chain_heads_window_idx" ON "observation_chain_heads"("station_id", "collected_at", "head_observation_seq");

-- CreateIndex
CREATE INDEX "chain_heads_current_idx" ON "observation_chain_heads"("station_id", "type", "collected_at" DESC, "head_observation_seq" DESC);

-- AddForeignKey
ALTER TABLE "observations" ADD CONSTRAINT "observations_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "observation_chain_heads" ADD CONSTRAINT "observation_chain_heads_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingest_batches" ADD CONSTRAINT "ingest_batches_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
