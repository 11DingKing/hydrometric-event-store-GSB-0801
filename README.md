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

| 组件 | 版本 |
| --- | --- |
| Node.js | 22 LTS（>= 22） |
| NestJS | 11 |
| Prisma | 6 |
| PostgreSQL | 15+（开发环境使用 17） |
| TypeScript | 5（strict 全开） |
| Jest + Supertest | 单元测试 / e2e 测试 |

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

该脚本会：
1. 创建站点 `station-cd-17`；
2. 第一批写入 `o-001`（21.4 mm 雨量）和 `o-002`（4.82 m 水位）；
3. 第二批携带第一批返回的断点 token：重复 `o-001`（幂等忽略），再用 `o-003` 把 `o-002` 更正为 4.79 m；
4. 打印当前值与 `o-003` 的完整校正链。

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

| 命令 | 说明 |
| --- | --- |
| `npm run typecheck` | TypeScript 严格类型检查（`tsc --noEmit`） |
| `npm run build` | 编译到 `dist/`（`nest build`） |
| `npm run start` | 直接启动（ts-node 通过 nest start） |
| `npm run start:dev` | 监听模式启动 |
| `npm run start:prod` | 运行编译产物 `dist/main.js` |
| `npm run prisma:generate` | 生成 Prisma Client |
| `npm run prisma:migrate` | 开发迁移（`prisma migrate dev`） |
| `npm run prisma:deploy` | 应用迁移（`prisma migrate deploy`） |
| `npm run seed` | 写入初始数据 |
| `npm test` | 运行单元测试（Jest，`src/**/*.spec.ts`） |
| `npm run test:e2e` | 运行 e2e 测试（需要 `DATABASE_URL_TEST`） |
| `npm run test:cov` | 覆盖率报告 |

---

## 5. 数据模型

### Station（站点）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PK | 站点业务 ID，如 `station-cd-17` |
| `name` | TEXT NULL | 站点名称 |
| `createdAt` / `updatedAt` | TIMESTAMPTZ | 时间戳 |

### Observation（观测事件）

固定保留的业务字段：**站点 ID、观测 ID、采集时间、接收时间、值、单位**。外加校正链所需的结构字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | UUID PK | 内部记录 ID（写入时生成，用于自引用外键） |
| `seq` | BIGSERIAL UNIQUE | 单调递增入库序列号，作为分页/断点的稳定排序键 |
| `stationId` | TEXT FK | 站点 ID |
| `observationId` | TEXT | 观测业务 ID，如 `o-001` |
| `collectedAt` | TIMESTAMPTZ | 采集时间（设备观测时间，独立于接收时间） |
| `receivedAt` | TIMESTAMPTZ | 接收时间（网关/服务端收到时间） |
| `value` | DECIMAL(14,4) | 观测值，字符串传输以保证精度 |
| `unit` | TEXT | 单位，如 `mm`、`m` |
| `correctsId` | UUID NULL **UNIQUE** | 指向被更正的前一版本内部 ID；唯一约束保证每个版本至多一个后继（线性链） |
| `rootObservationId` | TEXT | 校正链根版本的业务 ID（链的逻辑观测标识） |
| `version` | INT | 链上版本号，初始版本为 1 |
| `createdAt` | TIMESTAMPTZ | 入库时间 |

约束与索引：

- `UNIQUE(stationId, observationId)`：同一站点观测 ID 唯一，保证幂等。
- `UNIQUE(correctsId)`：每个观测最多被一个后继更正，**数据库层强制链不分叉**。
- `(stationId, collectedAt)`、`(stationId, unit, seq)`、`(stationId, rootObservationId, version)` 等索引支撑查询。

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
    "cursor": "<可选，上一批返回的 nextCursor>",
    "items": [
      {
        "observationId": "o-001",
        "collectedAt": "2026-08-01T08:00:00.000Z",
        "receivedAt": "2026-08-01T08:05:10.000Z",
        "value": "21.4",
        "unit": "mm"
      },
      {
        "observationId": "o-003",
        "collectedAt": "2026-08-01T08:00:00.000Z",
        "receivedAt": "2026-08-01T09:10:30.000Z",
        "value": "4.79",
        "unit": "m",
        "correctsObservationId": "o-002"
      }
    ]
  }'
```

响应（逐条结果）：

```json
{
  "stationId": "station-cd-17",
  "cursor": null,
  "nextCursor": "eyJ2IjoxLCJzZXEiOiIzIn0",
  "acceptedCount": 2,
  "rejectedCount": 0,
  "results": [
    { "observationId": "o-001", "status": "created", "version": 1, "correctsObservationId": null },
    { "observationId": "o-003", "status": "corrected", "version": 2, "correctsObservationId": "o-002" }
  ]
}
```

**逐条状态说明**：

| status | 含义 |
| --- | --- |
| `created` | 新建一条初始观测（新链） |
| `corrected` | 作为新版本追加到校正链 |
| `duplicate` | `(stationId, observationId)` 已存在，幂等忽略 |
| `conflict` | 目标观测已被其他版本更正（并发更正失败），应对最新 head 重试 |
| `broken_chain` | `correctsObservationId` 指向的观测不存在（断链） |
| `error` | 其他错误（详见 `error` 字段） |

### 6.3 时间窗分页查询

```bash
curl "http://localhost:3000/api/v1/observations?stationId=station-cd-17&fromCollectedAt=2026-08-01T00:00:00Z&toCollectedAt=2026-08-02T00:00:00Z&limit=100"
```

参数：

| 参数 | 说明 |
| --- | --- |
| `stationId` | 站点 ID |
| `fromCollectedAt` / `toCollectedAt` | 采集时间窗（含），ISO 8601 |
| `unit` | 按单位过滤，如 `mm` / `m` |
| `cursor` | 上一页返回的 `nextCursor` |
| `limit` | 每页条数，默认 100，最大 1000 |
| `includeHistory` | `false`（默认）仅返回每条逻辑观测的最新有效版本（head）；`true` 返回全部版本 |

响应：

```json
{
  "items": [ { "observationId": "o-003", "value": "4.7900", "version": 2, "isHead": true, "...": "..." } ],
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

### 6.5 完整历史查询

返回某观测所在校正链的全部版本（从旧到新）：

```bash
curl "http://localhost:3000/api/v1/observations/o-003/history?stationId=station-cd-17"
```

```json
{
  "rootObservationId": "o-002",
  "count": 2,
  "versions": [
    { "observationId": "o-002", "version": 1, "value": "4.8200", "isHead": false },
    { "observationId": "o-003", "version": 2, "value": "4.7900", "isHead": true }
  ]
}
```

---

## 7. 关键语义与并发保证

### 7.1 批量写入：逐条原子，非整批回滚

**明确策略：逐条返回结果（partial success），不整批原子失败。**

- 每个 `item` 在一次独立的数据库写入中落库（单条 INSERT 本身原子）。
- 重复 → `duplicate`；断链 → `broken_chain`；并发冲突 → `conflict`，均不影响批次中其他条目。
- 批次在服务端按数组顺序处理；同一批次内后一条可以更正前一条（前一条已提交可见）。
- 若中途发生基础设施故障（如进程崩溃、数据库断连），**已成功写入的条目保留，未处理的条目不写入**；客户端重传整批即可，重复数据被幂等忽略，不会产生重复或脏数据。
- 对瞬时的引擎断连/连接池超时，repository 层带有限制次数的指数退避重试；由于写入以 `observationId` 幂等，重试是安全的。

### 7.2 校正链与并发更正

- 更正必须通过 `correctsObservationId` 引用一个**已存在且仍是当前 head** 的观测。
- 每条记录不可变；更正只会新增一条版本，从不更新或覆盖旧值。
- `correctsId` 上的 **UNIQUE 约束**保证任一版本至多一个后继，因此链是线性的，不可能出现分叉。
- 两个请求并发更正同一观测时：两者都尝试插入指向同一父版本的记录，数据库唯一约束只允许一个成功；另一个收到 `conflict`。客户端应针对最新 head 重新提交更正。结果链唯一确定。

### 7.3 断点 token 与分页一致性

- 断点 token 是不透明的 base64url 字符串，内部编码单调递增的入库序列号 `seq`。
- 写入响应返回 `nextCursor`，可作为下一批 `cursor` 续传，也可作为查询起点。
- 查询分页使用 `WHERE seq > cursor ORDER BY seq ASC LIMIT n` 的 keyset 分页：
  - **不漏项**：所有新写入的记录 `seq` 严格递增，晚到/乱序数据只要在时间窗内、`seq` 大于游标，就会在后续页出现。
  - **不重复**：游标严格前移，同一记录不会出现在两页中。
  - **不混版本**：每条 SQL 语句在 PostgreSQL MVCC 快照上执行，同一响应内要么看到更正前、要么看到更正后，不会把一条链的新旧版本混在同一响应里。`includeHistory=false` 时通过 `successor IS NULL` 只返回 head。
- 跨越多个分页请求时，每一页是各自时间点的一致快照；实时追加写入会被后续页捕获（这正是“边写边查不漏”的语义）。

### 7.4 当前值

当前值取每个单位的 head 中 `collectedAt` 最新的一条。由于 head 判定使用 `NOT EXISTS successor`，在 MVCC 下不会返回已被更正的旧版本。

---

## 8. 测试

单元测试覆盖断点 token 编解码；e2e 测试覆盖：

- 站点创建/重复/不存在；
- 初始场景（新建、重复、链式更正、当前值、完整历史）；
- 重复幂等、断链引用、小数精度；
- 两个并发更正同一观测 → 一个 `corrected` 一个 `conflict`，链仍唯一；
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

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `DATABASE_URL` | 主数据库连接串 | — |
| `DATABASE_URL_TEST` | e2e 测试库连接串 | — |
| `PORT` | HTTP 端口 | 3000 |
| `NODE_ENV` | 运行环境 | development |
