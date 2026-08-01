-- CreateTable
CREATE TABLE "ingest_batches" (
    "batchId" TEXT NOT NULL,
    "stationId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ingest_batches_pkey" PRIMARY KEY ("batchId")
);
