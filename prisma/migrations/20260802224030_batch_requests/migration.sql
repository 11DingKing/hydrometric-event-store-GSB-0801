-- CreateTable
CREATE TABLE "batch_requests" (
    "id" BIGSERIAL NOT NULL,
    "batch_id" TEXT NOT NULL,
    "station_id" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "item_count" INTEGER NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "batch_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "batch_requests_station_id_created_at_idx" ON "batch_requests"("station_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "batch_station_batchid_uniq" ON "batch_requests"("station_id", "batch_id");

-- AddForeignKey
ALTER TABLE "batch_requests" ADD CONSTRAINT "batch_requests_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
