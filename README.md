# Hydrometric Event Store（水雨情时序事件服务）

面向雨量站 / 水位站不稳定网络下批量补传场景的时序事件服务。技术栈：**Node.js LTS (>=20，开发使用 v22) · NestJS 10 · Prisma 5 · PostgreSQL >=15（开发使用 17）**，TypeScript `strict`，业务代码无 `any`，数据库访问只经过 Prisma repository 层。

## 核心语义（先读这里）

| 问题 | 本服务的答案 |
| --- | --- |
| 整批原子 or 逐条结果 | **逐条独立事务，非整批原子**。批次中每条记录各自提交，响应按条返回 `created / corrected / duplicate / rejected`。中途失败（客户端断连、单条错误）只影响未提交的那一条，已提交条目不回滚。 |
| 幂等去重 | `(stationId, observationId)` 唯一。相同载荷重投 → `duplicate`（不产生新数据）；同 ID 不同载荷 → `rejected: OBSERVATION_ID_CONFLICT`（**原始观测不可覆盖**）。 |
| 更正链 | 更正记录通过 `supersedesObservationId` 指向被更正观测，默认线性化到该链当前链头之后，形成单根、不分叉的校正链。查询默认只返回链头（最新有效版本），`/history` 展开完整链。 |
| 乐观并发更正（CAS） | 更正可携带 `expectedHeadObservationId` 声明客户端看到的链头：写入时链头仍等于该值才推进；否则该条返回 `rejected: STALE_CHAIN_HEAD` 并附上 `currentHeadObservationId`（当前链头）。**绝不按拿锁的偶然顺序偷偷改写请求语义**——败者未写入任何数据，以当前链头为 expectedHead 重试后才能接到获胜版本之后。e2e 与实机并发验证均通过：o-901/o-902 并发同 expectedHead → 恰一个 `corrected`，另一个 `STALE_CHAIN_HEAD` + 当前链头，重试后形成 o-900 → o-902 → o-901 单链。 |
| 并发更正同一观测（无 expectedHead） | 写入事务内对链头行 `SELECT ... FOR UPDATE` 串行化，叠加 `(stationId, supersedesObservationId)` 唯一索引兜底 + 冲突重试：只会形成**一条确定的有效链**（后到者挂在先提交者之后）。需要强一致客户端协调时请改用上面的 CAS 模式。 |
| 断链引用 | `supersedesObservationId` 指向不存在的观测 → 该条 `rejected: BROKEN_CHAIN_REFERENCE`，不影响批次其余条目；换新 batchId 重投后可收敛（e2e 已验证）。 |
| 断点 token（batchId） | 服务端登记 `(stationId, batchId)` 及**载荷哈希 + 首次逐条结果**。同 token + 相同载荷重投 → 原样回放首次逐条结果（`replay=true`，不重新处理）；同 token + **不同载荷** → `409 BATCH_TOKEN_CONFLICT`；并发同 token 请求以先完成登记者的结果为准回放。 |
| 持续写入下的读取一致性 | 时间窗分页使用 `(collectedAt, seq)` keyset（非 offset），翻页过程中有写入（含迟到数据落在窗口前部）也**不漏项、不重复**；每次查询为单条 SELECT（语句级快照），链头投影与原始写入同事务更新，**不会读到新旧版本混合**的状态。 |

## 数据模型（`prisma/schema.prisma`）

- `observations`（原始观测，只追加）：站点 ID `station_id`、观测 ID `observation_id`、链根 `chain_root_observation_id`、类型 `type`（RAINFALL/WATER_LEVEL）、值 `value`、单位 `unit`、采集时间 `collected_at`、接收时间 `received_at`（彼此独立）、`supersedes_observation_id`、批次 token `batch_id`、服务端单调序号 `seq`。
- `observation_chain_heads`（每链“当前有效版本”投影，派生数据，与原始写入同事务维护）。
- `ingest_batches`（断点 token 登记：`request_hash` 载荷 sha256 + `results` 首次逐条结果，用于同载荷回放 / 异载荷 409 判定）、`stations`（站点）。

## 原生安装与启动

```bash
# macOS (Homebrew)
brew install node@22 postgresql@16
brew services start postgresql@16

# Ubuntu 24.04
sudo apt install postgresql-16        # Node.js 22: https://github.com/nodesource/distributions
sudo systemctl enable --now postgresql

# 建库（postgres 为示例账号，按实际调整）
createdb -U postgres hydrometric
createdb -U postgres hydrometric_test   # e2e 测试库

# 项目
npm install                            # 自动执行 prisma generate
cp .env.example .env                   # 修改 DATABASE_URL / E2E_DATABASE_URL
npm run prisma:migrate                 # prisma migrate deploy：应用 prisma/migrations
npm run build
npm start                              # 开发；生产：npm run start:prod
```

服务启动后：API 在 `http://localhost:3000`，Swagger UI 在 `/docs`（JSON：`/docs-json`，静态导出：`openapi/openapi.json`，重新生成 `npm run openapi:export`）。

## 类型检查 / 构建 / 测试 / 启动

```bash
npm run typecheck    # tsc --noEmit（strict，含 test/ 与 scripts/）
npm run build        # nest build → dist/
npm test             # 单元测试（不依赖数据库）
npm run test:e2e     # e2e（需要 E2E_DATABASE_URL 指向的测试库，会清空数据）
npm start            # 启动（先 cp .env.example .env 并 migrate）
```

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/stations` | 创建站点 |
| GET | `/stations`、`/stations/:stationId` | 站点列表 / 详情 |
| POST | `/stations/:stationId/ingest` | 批量写入（逐条独立事务；`batchId` 断点 token） |
| GET | `/stations/:stationId/observations` | 时间窗 `[from,to)`，`view=effective(默认)\|all`，`type`、`limit`、`cursor` 断点分页 |
| GET | `/stations/:stationId/observations/:observationId` | 该观测所在链的当前有效版本 |
| GET | `/stations/:stationId/observations/:observationId/history` | 完整校正链（含被更正旧版本） |
| GET | `/stations/:stationId/current?type=` | 站点当前值（每类型最新有效版本） |
| GET | `/stations/:stationId/aggregates/:aggregateId` | 命名聚合查询；已注册 `aggregate-0801-01`（按采集时间累计雨量） |

## 聚合查询 aggregate-0801-01

按采集时间（collectedAt）对雨量做累计，窗口 `[from, to)`。**累计值只使用各链有效版本**（链头投影的单语句快照）：

- 被更正的旧版本不参与累计（链头已指向新值）——雨量链更正前后 `total` 精确切换，不重复累计；
- 批次重放（含重复 `batch-20260801-002`）不产生新数据——累计结果逐字节不变；
- 迟到数据（如 07:50 采集的 o-004）按 collectedAt 进入累计序列最前端——不会被跳过；
- 响应含 `points`（逐点 `value` 与 `cumulative`）与 `total`，值按 4 位小数定点累加，无浮点误差。

```bash
curl "$B/stations/station-cd-17/aggregates/aggregate-0801-01?from=2026-08-01T00:00:00Z&to=2026-08-02T00:00:00Z"
# → {"total":25,"points":[{"observationId":"o-004","value":3.6,"cumulative":3.6},
#    {"observationId":"o-001","value":21.4,"cumulative":25}], "source":"effective", ...}
```

## 第二轮并发更正的客户端流程

1. o-006、o-007 并发携带 `expectedHeadObservationId=o-005` 提交；
2. 恰一个 `corrected` 推进链头，另一个得到 `STALE_CHAIN_HEAD` 且响应中 `currentHeadObservationId` 即 `<winnerObservationId>`；
3. 败者**引用响应中返回的 winnerObservationId** 作为新的 `expectedHeadObservationId` 重试 → 接到获胜版本之后；
4. 链保持线性无环（实机：o-002 → o-003 → o-005 → o-007 → o-006），e2e 用 `assertLinearChain` 沿 supersedes 走回链根验证无环。

## 验收脚本（README 可复现）

```bash
B=http://localhost:3000
curl -X POST $B/stations -H 'content-type: application/json' \
  -d '{"id":"station-cd-17","name":"成都 17 号水文站"}'

# 第一批：21.4mm 雨量 o-001、4.82m 水位 o-002
curl -X POST $B/stations/station-cd-17/ingest -H 'content-type: application/json' -d '{
  "batchId":"batch-001",
  "items":[
    {"observationId":"o-001","type":"rainfall","value":21.4,"unit":"mm",
     "collectedAt":"2026-08-01T08:00:00.000Z","receivedAt":"2026-08-01T08:05:11.000Z"},
    {"observationId":"o-002","type":"water_level","value":4.82,"unit":"m",
     "collectedAt":"2026-08-01T08:00:00.000Z","receivedAt":"2026-08-01T08:05:12.000Z"}]}'
# → counts: {created:2}

# 第二批：重复 o-001（duplicate），o-003 更正 o-002 为 4.79m（corrected），断点 token + 独立采集/接收时间
curl -X POST $B/stations/station-cd-17/ingest -H 'content-type: application/json' -d '{
  "batchId":"batch-002",
  "items":[
    {"observationId":"o-001","type":"rainfall","value":21.4,"unit":"mm",
     "collectedAt":"2026-08-01T08:00:00.000Z","receivedAt":"2026-08-01T08:05:11.000Z"},
    {"observationId":"o-003","type":"water_level","value":4.79,"unit":"m",
     "collectedAt":"2026-08-01T08:00:00.000Z","receivedAt":"2026-08-01T08:11:40.000Z",
     "supersedesObservationId":"o-002"}]}'
# → o-001: duplicate；o-003: corrected, supersedesObservationId=o-002

curl $B/stations/station-cd-17/observations/o-002            # 当前有效版本 = o-003 (4.79m, versionCount=2)
curl $B/stations/station-cd-17/observations/o-002/history    # 完整链 o-002 → o-003
curl "$B/stations/station-cd-17/observations?view=all"       # 3 条原始记录
curl $B/stations/station-cd-17/current                       # 雨量 21.4mm / 水位 4.79m

# 第三批 batch-20260801-003：o-004 迟到雨量（07:50 采集 / 09:20 接收）；
# o-005 以 expectedHeadObservationId=o-003 做 CAS，把水位从 4.79m 更正为 4.76m
curl -X POST $B/stations/station-cd-17/ingest -H 'content-type: application/json' -d '{
  "batchId":"batch-20260801-003",
  "items":[
    {"observationId":"o-004","type":"rainfall","value":3.6,"unit":"mm",
     "collectedAt":"2026-08-01T07:50:00.000Z","receivedAt":"2026-08-01T09:20:00.000Z"},
    {"observationId":"o-005","type":"water_level","value":4.76,"unit":"m",
     "collectedAt":"2026-08-01T08:00:00.000Z","receivedAt":"2026-08-01T09:20:05.000Z",
     "supersedesObservationId":"o-003","expectedHeadObservationId":"o-003"}]}'
# → o-004: created；o-005: corrected（supersedes=o-003）。链变为 o-002 → o-003 → o-005
# 相同载荷重投 → replay=true 原样回放；异载荷同 token → 409 BATCH_TOKEN_CONFLICT
# 并发以 expectedHeadObservationId=o-003 再提一条更正 → STALE_CHAIN_HEAD + currentHeadObservationId=o-005
```

## 写入条目状态码

| status / code | 含义 |
| --- | --- |
| `created` | 新观测（新链根） |
| `corrected` | 更正已入链；`record.supersedesObservationId` 为线性化后的实际前驱 |
| `duplicate` | 幂等重放（载荷逐字段一致且属同一链），未产生新数据 |
| `rejected: VALIDATION_FAILED` | 类型/单位不一致（rainfall↔mm、water_level↔m）、负雨量，或 expectedHead 未搭配 supersedes |
| `rejected: BROKEN_CHAIN_REFERENCE` | 断链引用：被更正观测不存在 |
| `rejected: OBSERVATION_ID_CONFLICT` | 同 ID 不同载荷（原始观测不可覆盖） |
| `rejected: TYPE_MISMATCH / UNIT_MISMATCH` | 更正与链的类型/单位不一致 |
| `rejected: STALE_CHAIN_HEAD` | 乐观并发失败：链头已不等于 `expectedHeadObservationId`；响应附 `currentHeadObservationId`，以其为 expectedHead 重试即可接到当前链头之后 |
| `rejected: INTERNAL` | 单条意外错误（如连接中断），批次其余条目继续，可安全重试 |
| HTTP 409 `BATCH_TOKEN_CONFLICT` | 同一 batchId 携带与首次登记不同的载荷（整批拒绝，未处理任何条目） |

## 目录结构

```
prisma/schema.prisma            # 模型；prisma/migrations/ 迁移（migrate deploy 应用）
src/prisma/                     # PrismaService（全局）
src/stations/                   # 站点 controller/service/repository
src/observations/               # 观测 controller/service/repository（核心写入与查询逻辑）
src/common/cursor.ts            # keyset 断点 token 编解码
test/hydrometric.e2e-spec.ts    # e2e：验收场景、乱序、并发更正、分页一致性、中途失败
scripts/export-openapi.ts       # 导出 openapi/openapi.json（无需数据库）
```
