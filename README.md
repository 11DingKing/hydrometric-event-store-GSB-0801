# 水雨情时序事件服务 (Hydrometric Event Store)

基于 **Node.js 22 LTS + NestJS + Prisma + PostgreSQL** 的水雨情时序事件存储服务。面向网络不稳定的雨量站/水位站批量补传场景，支持站点管理、观测批量写入、时间窗分页查询、当前值查询和完整校正历史查询。

核心特性：

- **原始观测不可覆盖**：每条观测一经写入即不可变。
- **线性校正链**：更正通过 `correctsObservationId` 指向前一版本，形成版本链；数据库层唯一约束保证每个版本至多有一个后继，**绝不会分叉**。
- **批量逐条结果**：重复、乱序、链式更正、断链引用逐条返回状态，便于客户端处理。
- **幂等写入**：相同 `(stationId, observationId)` 重复写入自动忽略。
- **断点 token**：写入与查询统一使用不透明的 base64url 断点 token，支持断点续传/续查。
- **并发安全**：两个请求并发更正同一观测时，只有一个成功，另一个返回 `conflict`，链始终唯一确定。
- **读一致性**：基于单调递增的入库序列号 `seq` 做 keyset 分页，配合 PostgreSQL MVCC，持续写入期间不会漏项、重复或在同一响应中读到前后版本混杂的状态。
- **TypeScript strict**：业务代码禁用 `any`；所有数据库访问只能通过 Prisma repository 层。

---

## 1. 技术栈与版本

| 组件             | 版本                   |
| ---------------- | ---------------------- |
| Node.js          | 22 LTS（>= 22）        |
| NestJS           | 11                     |
| Prisma           | 6                      |
| PostgreSQL       | 15+（开发环境使用 17） |
| TypeScript       | 5（strict 全开）       |
| Jest + Supertest | 单元测试 / e2e 测试    |

---

## 2. 目录结构

```
.
├── prisma/
│   ├── schema.prisma              # Prisma 数据模型
│   ├── seed.ts                    # 初始数据脚本（station-cd-17 场景）
│   └── migrations/                # 数据库迁移
├── src/
│   ├── main.ts                    # 引导、全局校验管道、Swagger
│   ├── app.module.ts
│   ├── common/
│   │   ├── cursor.ts              # 断点 token 编解码
│   │   └── retry.ts               # 瞬态错误重试（引擎断连/连接池）
│   ├── prisma/                    # PrismaService（全局）
│   ├── stations/                  # 站点模块（controller / service / repository / dto）
│   └── observations/              # 观测模块（controller / service / repository / dto）
├── test/
│   ├── app.e2e-spec.ts            # 端到端测试
│   ├── test-utils.ts
│   └── jest-e2e.json
├── package.json
├── tsconfig.json                  # strict: true
└── .env.example
```

**分层约束**：Controller → Service → Repository → Prisma。只有 `*.repository.ts` 可以引用 `PrismaService`，业务代码中不出现 `any`。

---

## 3. 原生安装与启动

### 3.1 前置条件

- Node.js >= 22（`node --version` 应为 v22.x）
- 一个可访问的 PostgreSQL（本地或 Docker）

### 3.2 安装依赖

```bash
npm install
```

### 3.3 配置环境变量

```bash
cp .env.example .env
```

按实际环境编辑 `.env`：

```dotenv
DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/hydrometric_event_store?schema=public&connection_limit=20&pool_timeout=30"
DATABASE_URL_TEST="postgresql://USER:PASSWORD@localhost:5432/hydrometric_event_store_test?schema=public&connection_limit=20&pool_timeout=30"
PORT="3000"
```

> 若 PostgreSQL 跑在本机默认 socket 且使用当前系统用户，可省略用户名密码：
> `postgresql://localhost:5432/hydrometric_event_store?schema=public`

可选：用 Docker 快速起一个 PostgreSQL：

```bash
docker run -d --name hydrometric-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=hydrometric_event_store -p 5432:5432 postgres:17
```

### 3.4 创建数据库

```bash
createdb hydrometric_event_store
createdb hydrometric_event_store_test
```

（或用 `psql` / 图形工具创建两个空库。）

### 3.5 生成 Prisma Client 并执行迁移

```bash
npx prisma generate
npx prisma migrate deploy      # 生产/已存在迁移
# 开发环境若要在改 schema 后生成新迁移：
# npx prisma migrate dev --name <migration_name>
```

### 3.6 写入初始数据（可选）

```bash
npm run seed
```

该脚本会（每个批次都带 `batchId`，可重复执行回放首次结果）：

1. 创建站点 `station-cd-17`；
2. `batch-20260801-001`：写入 `o-001`（21.4 mm 雨量）和 `o-002`（4.82 m 水位）；
3. `batch-20260801-002`：携带第一批返回的断点 token，重复 `o-001`（幂等忽略），再用 `o-003` 把 `o-002` 更正为 4.79 m；
4. `batch-20260801-003`：写入迟到雨量 `o-004`（采集 07:50Z、接收 09:20Z，3.6 mm），并用 `o-005` 以 `expectedHeadObservationId=o-003` 把水位链头 `o-003` 更正为 4.76 m（version 3）；
5. `batch-20260801-004`：`o-006` 仍以 `o-003` 为预期链头提交，返回 `stale_chain_head` 并在 `currentHead` 中给出获胜者 `o-005`；
6. `batch-20260801-005`：把失败的 `o-006` 改为引用响应中的获胜者 `o-005` 后重试，更正为 4.77 m（version 4），链为 `o-002 → o-003 → o-005 → o-006`；
7. `aggregate-0801-01`：按采集时间统计 8 月 1 日累计雨量（o-001 21.4 + o-004 3.6 = 25.0 mm，仅 head）；
8. 重复 `batch-20260801-002`（携带旧 cursor）回放首次结果（`replayed:true`），不产生新写入、不形成环、累计值仍为 25.0000。

### 3.7 启动服务

开发模式（热重载）：

```bash
npm run start:dev
```

生产模式：

```bash
npm run build
npm run start:prod
```

服务默认监听 `http://localhost:3000`，API 前缀为 `/api/v1`。

- Swagger / OpenAPI 文档：`http://localhost:3000/api/docs`
- OpenAPI JSON：`http://localhost:3000/api/docs-json`

---

## 4. 常用命令

| 命令                      | 说明                                      |
| ------------------------- | ----------------------------------------- |
| `npm run typecheck`       | TypeScript 严格类型检查（`tsc --noEmit`） |
| `npm run build`           | 编译到 `dist/`（`nest build`）            |
| `npm run start`           | 直接启动（ts-node 通过 nest start）       |
| `npm run start:dev`       | 监听模式启动                              |
| `npm run start:prod`      | 运行编译产物 `dist/main.js`               |
| `npm run prisma:generate` | 生成 Prisma Client                        |
| `npm run prisma:migrate`  | 开发迁移（`prisma migrate dev`）          |
| `npm run prisma:deploy`   | 应用迁移（`prisma migrate deploy`）       |
| `npm run seed`            | 写入初始数据                              |
| `npm test`                | 运行单元测试（Jest，`src/**/*.spec.ts`）  |
| `npm run test:e2e`        | 运行 e2e 测试（需要 `DATABASE_URL_TEST`） |
| `npm run test:cov`        | 覆盖率报告                                |

---

## 5. 数据模型

### Station（站点）

| 字段                      | 类型        | 说明                            |
| ------------------------- | ----------- | ------------------------------- |
| `id`                      | TEXT PK     | 站点业务 ID，如 `station-cd-17` |
| `name`                    | TEXT NULL   | 站点名称                        |
| `createdAt` / `updatedAt` | TIMESTAMPTZ | 时间戳                          |

### Observation（观测事件）

固定保留的业务字段：**站点 ID、观测 ID、采集时间、接收时间、值、单位**。外加校正链所需的结构字段：

| 字段                | 类型                 | 说明                                                                    |
| ------------------- | -------------------- | ----------------------------------------------------------------------- |
| `id`                | UUID PK              | 内部记录 ID（写入时生成，用于自引用外键）                               |
| `seq`               | BIGSERIAL UNIQUE     | 单调递增入库序列号，作为分页/断点的稳定排序键                           |
| `stationId`         | TEXT FK              | 站点 ID                                                                 |
| `observationId`     | TEXT                 | 观测业务 ID，如 `o-001`                                                 |
| `collectedAt`       | TIMESTAMPTZ          | 采集时间（设备观测时间，独立于接收时间）                                |
| `receivedAt`        | TIMESTAMPTZ          | 接收时间（网关/服务端收到时间）                                         |
| `value`             | DECIMAL(14,4)        | 观测值，字符串传输以保证精度                                            |
| `unit`              | TEXT                 | 单位，如 `mm`、`m`                                                      |
| `correctsId`        | UUID NULL **UNIQUE** | 指向被更正的前一版本内部 ID；唯一约束保证每个版本至多一个后继（线性链） |
| `rootObservationId` | TEXT                 | 校正链根版本的业务 ID（链的逻辑观测标识）                               |
| `version`           | INT                  | 链上版本号，初始版本为 1                                                |
| `createdAt`         | TIMESTAMPTZ          | 入库时间                                                                |

约束与索引：

- `UNIQUE(stationId, observationId)`：同一站点观测 ID 唯一，保证幂等。
- `UNIQUE(correctsId)`：每个观测最多被一个后继更正，**数据库层强制链不分叉**。
- `(stationId, collectedAt)`、`(stationId, unit, seq)`、`(stationId, rootObservationId, version)` 等索引支撑查询。

### BatchRequest（批次幂等凭据）

| 字段                              | 类型        | 说明                                                                        |
| --------------------------------- | ----------- | --------------------------------------------------------------------------- |
| `stationId` + `batchId`           | TEXT PK     | 复合主键，`batchId` 是调用方提供的批次幂等 token（如 `batch-20260801-003`） |
| `payloadHash`                     | TEXT        | 本批次载荷（items + cursor，规范化 JSON 后 SHA-256）                        |
| `status`                          | ENUM        | `PROCESSING` / `COMPLETED`                                                  |
| `result`                          | JSONB       | 首次处理的完整响应（回放时原样返回）                                        |
| `acceptedCount` / `rejectedCount` | INT         | 首次处理计数                                                                |
| `createdAt` / `completedAt`       | TIMESTAMPTZ | 认领与完成时间                                                              |

---

## 6. API 参考

Base URL：`/api/v1`

### 6.1 站点

#### 创建站点

```bash
curl -X POST http://localhost:3000/api/v1/stations \
  -H 'Content-Type: application/json' \
  -d '{"stationId":"station-cd-17","name":"成都17号站"}'
```

#### 查询站点

```bash
curl http://localhost:3000/api/v1/stations
curl http://localhost:3000/api/v1/stations/station-cd-17
```

### 6.2 批量写入观测

```bash
curl -X POST http://localhost:3000/api/v1/observations/batch \
  -H 'Content-Type: application/json' \
  -d '{
    "stationId": "station-cd-17",
    "batchId": "batch-20260801-003",
    "cursor": "<可选，上一批返回的 nextCursor>",
    "items": [
      {
        "observationId": "o-004",
        "collectedAt": "2026-08-01T07:50:00.000Z",
        "receivedAt": "2026-08-01T09:20:00.000Z",
        "value": "3.6",
        "unit": "mm"
      },
      {
        "observationId": "o-005",
        "collectedAt": "2026-08-01T08:00:00.000Z",
        "receivedAt": "2026-08-01T09:20:00.000Z",
        "value": "4.76",
        "unit": "m",
        "correctsObservationId": "o-003",
        "expectedHeadObservationId": "o-003"
      }
    ]
  }'
```

请求字段：

| 字段                                | 说明                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `stationId`                         | 站点 ID                                                                                                              |
| `batchId`                           | **可选**批次幂等 token。相同 `(stationId, batchId)` 且载荷一致时回放首次结果；载荷不一致返回 `409 BATCH_ID_CONFLICT` |
| `cursor`                            | 可选断点 token                                                                                                       |
| `items[].correctsObservationId`     | 被更正的前一版本；必须是当前链头                                                                                     |
| `items[].expectedHeadObservationId` | **可选**乐观并发：提交方认为的当前链头；与实际不符返回 `stale_chain_head`                                            |

响应（逐条结果）：

```json
{
  "stationId": "station-cd-17",
  "batchId": "batch-20260801-003",
  "replayed": false,
  "cursor": null,
  "nextCursor": "eyJ2IjoxLCJzZXEiOiI1In0",
  "acceptedCount": 2,
  "rejectedCount": 0,
  "results": [
    {
      "observationId": "o-004",
      "status": "created",
      "version": 1,
      "correctsObservationId": null,
      "currentHead": null
    },
    {
      "observationId": "o-005",
      "status": "corrected",
      "version": 3,
      "correctsObservationId": "o-003",
      "currentHead": null
    }
  ]
}
```

**逐条状态说明**：

| status             | 含义                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------- |
| `created`          | 新建一条初始观测（新链）                                                                |
| `corrected`        | 作为新版本追加到校正链                                                                  |
| `duplicate`        | `(stationId, observationId)` 已存在，幂等忽略                                           |
| `stale_chain_head` | 预期链头与实际链头不一致（含并发更正落败），在 `currentHead` 中回传当前链头，应对其重试 |
| `broken_chain`     | `correctsObservationId` 指向的观测不存在（断链）                                        |
| `error`            | 其他错误（详见 `error` 字段）                                                           |

`stale_chain_head` 时的 `currentHead` 形如：

```json
{ "observationId": "o-005", "version": 3, "value": "4.7600", "unit": "m" }
```

### 6.3 时间窗分页查询

```bash
curl "http://localhost:3000/api/v1/observations?stationId=station-cd-17&fromCollectedAt=2026-08-01T00:00:00Z&toCollectedAt=2026-08-02T00:00:00Z&limit=100"
```

参数：

| 参数                                | 说明                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| `stationId`                         | 站点 ID                                                                      |
| `fromCollectedAt` / `toCollectedAt` | 采集时间窗（含），ISO 8601                                                   |
| `unit`                              | 按单位过滤，如 `mm` / `m`                                                    |
| `cursor`                            | 上一页返回的 `nextCursor`                                                    |
| `limit`                             | 每页条数，默认 100，最大 1000                                                |
| `includeHistory`                    | `false`（默认）仅返回每条逻辑观测的最新有效版本（head）；`true` 返回全部版本 |

响应：

```json
{
  "items": [
    {
      "observationId": "o-003",
      "value": "4.7900",
      "version": 2,
      "isHead": true,
      "...": "..."
    }
  ],
  "nextCursor": "eyJ2IjoxLCJzZXEiOiIxMDEifQ",
  "hasMore": true
}
```

### 6.4 当前值查询

返回每个单位（如雨量 `mm`、水位 `m`）的最新有效版本：

```bash
curl "http://localhost:3000/api/v1/observations/current?stationId=station-cd-17"
# 可按单位过滤
curl "http://localhost:3000/api/v1/observations/current?stationId=station-cd-17&unit=m"
```

### 6.5 累计雨量查询（按采集时间）

按采集时间窗汇总指定单位（默认 `mm` 雨量）的累计值。**只统计各校正链的当前有效版本（head）**，已被更正的旧版本不重复累计；迟到数据只要采集时间落在窗口内即计入（不依赖接收时间/入库顺序）。

```bash
curl "http://localhost:3000/api/v1/observations/aggregate?stationId=station-cd-17&aggregateId=aggregate-0801-01&unit=mm&fromCollectedAt=2026-08-01T00:00:00Z&toCollectedAt=2026-08-02T00:00:00Z"
```

```json
{
  "stationId": "station-cd-17",
  "aggregateId": "aggregate-0801-01",
  "unit": "mm",
  "fromCollectedAt": "2026-08-01T00:00:00.000Z",
  "toCollectedAt": "2026-08-02T00:00:00.000Z",
  "count": 2,
  "sum": "25.0000",
  "observations": [
    {
      "observationId": "o-004",
      "value": "3.6000",
      "collectedAt": "2026-08-01T07:50:00.000Z",
      "isHead": true
    },
    {
      "observationId": "o-001",
      "value": "21.4000",
      "collectedAt": "2026-08-01T08:00:00.000Z",
      "isHead": true
    }
  ]
}
```

`sum` 为 4 位小数字符串，由单次查询（单一 MVCC 快照）内对 head 求和得到，与 `observations` 列表严格一致；即使期间发生更正或重放批次，累计值也不会把旧版本重复计入。

### 6.6 完整历史查询

返回某观测所在校正链的全部版本（从旧到新）：

```bash
curl "http://localhost:3000/api/v1/observations/o-006/history?stationId=station-cd-17"
```

```json
{
  "rootObservationId": "o-002",
  "count": 4,
  "versions": [
    {
      "observationId": "o-002",
      "version": 1,
      "value": "4.8200",
      "isHead": false
    },
    {
      "observationId": "o-003",
      "version": 2,
      "value": "4.7900",
      "isHead": false
    },
    {
      "observationId": "o-005",
      "version": 3,
      "value": "4.7600",
      "isHead": false
    },
    {
      "observationId": "o-006",
      "version": 4,
      "value": "4.7700",
      "isHead": true
    }
  ]
}
```

---

## 7. 关键语义与并发保证

### 7.1 批量写入：逐条原子，非整批回滚

**明确策略：逐条返回结果（partial success），不整批原子失败。**

- 每个 `item` 在一次独立的数据库写入中落库（单条 INSERT 本身原子）。
- 重复 → `duplicate`；断链 → `broken_chain`；预期链头过期/并发落败 → `stale_chain_head`，均不影响批次中其他条目。
- 批次在服务端按数组顺序处理；同一批次内后一条可以更正前一条（前一条已提交可见）。
- 若中途发生基础设施故障（如进程崩溃、数据库断连），**已成功写入的条目保留，未处理的条目不写入**；携带相同 `batchId` 重传整批即可：已写入的数据被幂等忽略，首次处理结果被原样回放，不会产生重复或脏数据。
- 对瞬时的引擎断连/连接池超时，repository 层带有限制次数的指数退避重试；由于写入以 `observationId` 幂等，重试是安全的。

### 7.2 校正链、乐观链头与并发更正

- 更正必须通过 `correctsObservationId` 引用一个**已存在且仍是当前 head** 的观测。
- `expectedHeadObservationId` 是可选的乐观并发字段：提交方声明“我认为当前链头是 X”。若实际链头已前进，返回 `stale_chain_head` 并在 `currentHead` 中回传当前链头，提交方据此重试。
- 每条记录不可变；更正只会新增一条版本，从不更新或覆盖旧值。
- `correctsId` 上的 **UNIQUE 约束**保证任一版本至多一个后继，因此链是线性的，不可能出现分叉。
- 两个请求并发更正同一观测时（例如 `o-005`、`o-006` 都以 `o-003` 为预期链头）：两者都尝试插入指向同一父版本的记录，数据库唯一约束只允许一个成功（`corrected`）；另一个收到 `stale_chain_head`，`currentHead` 指向获胜的新版本。结果链唯一确定，默认视图与完整历史都只是一条线性链。
- **失败更正的重试**：落败方读取响应中 `results[i].currentHead.observationId`（即 `<winnerObservationId>`），用它作为新的 `correctsObservationId` 与 `expectedHeadObservationId` 重新提交，即可把链继续向前延伸。例如 `o-006` 首次以 `o-003` 为预期链头得到 `stale_chain_head`、`currentHead.observationId=o-005`，重试时改为 `correctsObservationId=o-005` 后成功，链为 `o-002 → o-003 → o-005 → o-006`。
- **校正环防护**：更正只能追加到当前链头（`correctsObservationId` 必须等于 head），新观测 `observationId` 全局唯一不可重复插入，且禁止观测更正自身。因此结构上不可能形成环；完整历史始终是从根到 head 的线性序列。

### 7.3 批次幂等（batchId）

- `batchId` 是可选的批次幂等 token，以 `(stationId, batchId)` 为主键。
- 首次提交：认领（PROCESSING）→ 逐条处理 → 写入结果（COMPLETED）。
- 相同 `(stationId, batchId)` + **相同载荷**：回放首次结果，响应 `replayed: true`，不重复写入任何观测。
- 相同 `(stationId, batchId)` + **不同载荷**：返回 `409 BATCH_ID_CONFLICT`（token 冲突），防止调用方误用同一批次号提交不同数据。
- 相同 `(stationId, batchId)` + 相同载荷并发提交：其中一个处理，其余轮询等待后回放同一结果（claim + poll，唯一结果）。
- 载荷哈希只基于规范化后的 `items`（键排序、稳定 JSON），**不包含 `cursor`**——因此“继续使用旧 cursor”重放同一批次不会被误判为载荷冲突。重放不会产生新写入，故不会形成校正环、不会重复累计，也不会让晚到数据（如 `o-004`）被跳过。

### 7.4 断点 token 与分页一致性

- 断点 token 是不透明的 base64url 字符串，内部编码单调递增的入库序列号 `seq`。
- 写入响应返回 `nextCursor`，可作为下一批 `cursor` 续传，也可作为查询起点。
- 查询分页使用 `WHERE seq > cursor ORDER BY seq ASC LIMIT n` 的 keyset 分页：
  - **不漏项**：所有新写入的记录 `seq` 严格递增，晚到/乱序数据只要在时间窗内、`seq` 大于游标，就会在后续页出现。
  - **不重复**：游标严格前移，同一记录不会出现在两页中。
  - **不混版本**：每条 SQL 语句在 PostgreSQL MVCC 快照上执行，同一响应内要么看到更正前、要么看到更正后，不会把一条链的新旧版本混在同一响应里。`includeHistory=false` 时通过 `successor IS NULL` 只返回 head。
- 跨越多个分页请求时，每一页是各自时间点的一致快照；实时追加写入会被后续页捕获（这正是“边写边查不漏”的语义）。

### 7.5 当前值

当前值取每个单位的 head 中 `collectedAt` 最新的一条。由于 head 判定使用 `NOT EXISTS successor`，在 MVCC 下不会返回已被更正的旧版本。

---

## 8. 测试

单元测试覆盖断点 token 编解码；e2e 测试覆盖：

- 站点创建/重复/不存在；
- 初始场景（新建、重复、链式更正、当前值、完整历史）；
- 重复幂等、断链引用、小数精度；
- 两个并发更正同一观测 → 一个 `corrected` 一个 `stale_chain_head`（回传当前链头），链仍唯一；
- `expectedHeadObservationId` 过期返回 `stale_chain_head`；
- `o-005`/`o-006` 并发以 `o-003` 为预期链头 → 恰一个成功，另一个回传获胜链头，链仍线性；
- `batchId` 幂等：相同载荷回放首次结果（`replayed:true`）、不同载荷返回 `409 BATCH_ID_CONFLICT`、相同载荷并发提交只处理一次；
- 时间窗过滤、keyset 分页无重复无遗漏；
- `includeHistory` 展开全部版本；
- 数百条混合批次（重复 + 乱序 + 链式更正 + 断链）的逐条结果与查询；
- 8 路并发写入 + 6 路并发读取期间，分页无重复、当前值每单位仅一个 head；
- 10 路并发更正同一观测，只产生一条长度为 2 的链；
- 空批次/非法值的参数校验。

运行：

```bash
npm test            # 单元测试
npm run test:e2e    # e2e（需先创建好测试库并配置 DATABASE_URL_TEST）
```

---

## 9. 环境变量

| 变量                | 说明             | 默认        |
| ------------------- | ---------------- | ----------- |
| `DATABASE_URL`      | 主数据库连接串   | —           |
| `DATABASE_URL_TEST` | e2e 测试库连接串 | —           |
| `PORT`              | HTTP 端口        | 3000        |
| `NODE_ENV`          | 运行环境         | development |
