-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('PROCESSING', 'COMPLETED');

-- CreateTable
CREATE TABLE "batch_requests" (
    "station_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "status" "BatchStatus" NOT NULL DEFAULT 'PROCESSING',
    "result" JSONB,
    "accepted_count" INTEGER NOT NULL DEFAULT 0,
    "rejected_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "batch_requests_pkey" PRIMARY KEY ("station_id","batch_id")
);

-- CreateIndex
CREATE INDEX "batch_requests_station_status_idx" ON "batch_requests"("station_id", "status");

-- AddForeignKey
ALTER TABLE "batch_requests" ADD CONSTRAINT "batch_requests_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
