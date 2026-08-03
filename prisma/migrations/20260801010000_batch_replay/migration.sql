-- 批次回放：ingest_batches 增加载荷哈希与逐条结果存储
ALTER TABLE "ingest_batches" ADD COLUMN "request_hash" TEXT;
ALTER TABLE "ingest_batches" ADD COLUMN "results" JSONB;

-- 既有行（变更前登记的批次）没有可回放的载荷与结果：置为空哈希/空数组，
-- 之后任何重投都会因哈希不匹配得到 BATCH_TOKEN_CONFLICT（安全失败）
UPDATE "ingest_batches" SET "request_hash" = '', "results" = '[]'::jsonb;

ALTER TABLE "ingest_batches" ALTER COLUMN "request_hash" SET NOT NULL;
ALTER TABLE "ingest_batches" ALTER COLUMN "results" SET NOT NULL;
