# Hydrometric Event Store

水雨情时序事件服务。基于 **Node.js LTS (22) + NestJS + Prisma + PostgreSQL** 构建，支持站点管理、观测批量写入、时间窗查询、当前值查询和完整历史查询。

观测数据**不可覆盖**；更正以新版本追加，形成指向前一版本的校正链。查询默认返回每条逻辑观测的最新有效版本，也可展开完整历史。

---

## 核心特性

- **站点管理**：注册/查询雨量站、水位站。
- **批量原子写入**：单次请求可包含数百上千条记录（含重复、乱序、链式更正、断链引用）。
- **幂等去重**：相同 `(stationId, obsId)` 且内容完全一致的重传记录被安全跳过；内容冲突则整批失败。
- **不可变校正链**：原始观测永不修改；更正记录通过 `correctsObsId` 追加为新版本，`rootId` 归组、`version` 递增、`correctsId` 指向前一版本。
- **断点 token**：不透明游标，基于内部单调自增 id，支持边写边查的增量分页，不丢不重。
- **时间窗查询**：按**原始观测采集时间**过滤，更正不会改变事件所属时间窗。
- **当前值 / 完整历史**：获取站点最新有效值，或展开某条观测的全部版本。
- **快照隔离读**：读操作运行在 `REPEATABLE READ` 事务中，单次查询不会读到前后版本混在一起的中间状态。

---

## 技术栈

| 组件 | 版本 |
| --- | --- |
| Node.js | 22 LTS |
| NestJS | 11 |
| Prisma | 6 |
| PostgreSQL | 14+（开发环境为 17） |
| TypeScript | 5（`strict: true`，业务代码禁用 `any`） |

所有数据库访问都经过 `*.repository.ts`（Prisma repository 层），业务 service 不直接接触 Prisma Client。

---

## 原生安装

### 1. 前置条件

- Node.js >= 22
- PostgreSQL >= 14（本地监听 `localhost:5432`）

### 2. 安装依赖

```bash
npm install
```

### 3. 配置数据库连接

复制并按需修改 `.env`：

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/hydrometric?schema=public"
PORT=3000
PAGE_SIZE=100
```

测试库使用 `.env.test`（或通过环境变量覆盖）：

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/hydrometric_test?schema=public"
```

### 4. 创建数据库（如尚未创建）

```bash
createdb -h localhost -U postgres hydrometric
createdb -h localhost -U postgres hydrometric_test
```

### 5. 生成 Prisma Client 并执行迁移

```bash
npx prisma generate
npx prisma migrate deploy        # 生产/CI
# 开发环境可用：npx prisma migrate dev
```

### 6.（可选）写入种子数据

种子会创建 `station-cd-17`，并写入题目要求的两个批次场景：
- 第一批：雨量 `o-001`（21.4 mm）、水位 `o-002`（4.82 m）
- 第二批：重复的 `o-001`（被幂等跳过）、更正 `o-003`（将 `o-002` 更正为 4.79 m）

```bash
npm run seed
```

---

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 编译 TypeScript 到 `dist/`（`nest build`） |
| `npm run typecheck` | 类型检查（`tsc --noEmit`，覆盖 `src` 与 `prisma`） |
| `npm run start:dev` | 开发模式启动（热重载） |
| `npm run start` | 直接启动（ts-node） |
| `npm run start:prod` | 运行编译产物 `dist/main.js` |
| `npm test` | 运行全部 e2e 测试（Jest，串行） |
| `npm run test:cov` | 运行测试并生成覆盖率报告 |
| `npm run lint` | ESLint 检查/修复 |
| `npm run prisma:migrate` | 应用待执行迁移（`migrate deploy`） |
| `npm run db:reset` | 重置开发数据库 |
| `npm run seed` | 写入种子数据 |

### 启动服务

```bash
npm run start:dev
# 默认监听 http://localhost:3000
# OpenAPI 文档：http://localhost:3000/api/docs
```

### 运行测试

测试会对真实 PostgreSQL 执行（默认使用 `.env.test` 中的 `hydrometric_test` 库）。首次运行前确保已 `migrate deploy` 到测试库：

```bash
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/hydrometric_test?schema=public" npx prisma migrate deploy
npm test
```

---

## 数据模型

### Station

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 业务站点 ID（主键），如 `station-cd-17` |
| `name` | string? | 站点名称 |
| `type` | enum | `RAINFALL` / `WATER_LEVEL` |
| `description` | string? | 描述 |

### Observation

模型固定保留题目要求的字段：**站点 ID、观测 ID、采集时间、接收时间、值、单位**，并附加校正链所需字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | BigInt | 内部自增主键（单调递增，用于游标与外键） |
| `obsId` | string | 设备分配的观测 ID，幂等去重键，如 `o-001` |
| `stationId` | string | 站点 ID |
| `collectedAt` | timestamptz | **采集时间**（设备测量时刻） |
| `receivedAt` | timestamptz | **接收时间**（服务器收到时刻，与采集时间独立） |
| `value` | Decimal(18,4) | 观测值（精确十进制，避免浮点误差） |
| `unit` | string | 单位，如 `mm`、`m` |
| `breakpointToken` | string? | 不透明断点 token，服务端原样回传 |
| `correctsId` | BigInt? | 所更正的**前一版本**内部 id；原始观测为 null |
| `rootId` | BigInt | 校正链根 id，同一条逻辑观测的所有版本共享 |
| `version` | int | 链内从 1 递增的版本号 |

约束：
- `@@unique([stationId, obsId])`：同站点下观测 ID 唯一，保证幂等。
- 所有时间列为 `timestamptz`，正确保留 UTC 时区。

---

## HTTP API

OpenAPI/Swagger 文档位于 `/api/docs`。

### 站点

- `POST /stations` — 注册站点
- `GET /stations` — 列出所有站点
- `GET /stations/:id` — 查询单个站点

### 观测

- `POST /stations/:stationId/observations/batch` — **原子批量写入**
- `GET /stations/:stationId/observations` — 列表/时间窗/分页查询（返回最新有效版本）
- `GET /stations/:stationId/observations/current` — 当前值（最新一条有效版本）
- `GET /stations/:stationId/observations/:obsId/history` — 完整校正链历史

### 批量写入示例

```json
POST /stations/station-cd-17/observations/batch
{
  "observations": [
    {
      "obsId": "o-001",
      "value": 21.4,
      "unit": "mm",
      "collectedAt": "2026-08-01T10:00:00.000Z",
      "receivedAt": "2026-08-01T10:05:00.000Z",
      "breakpointToken": "bp-batch1-001"
    },
    {
      "obsId": "o-003",
      "value": 4.79,
      "unit": "m",
      "collectedAt": "2026-08-01T10:00:00.000Z",
      "receivedAt": "2026-08-01T11:30:00.000Z",
      "breakpointToken": "bp-batch2-003",
      "correctsObsId": "o-002"
    }
  ]
}
```

响应：

```json
{
  "inserted": 2,
  "duplicatesSkipped": 0,
  "correctionsAppended": 1,
  "insertedObsIds": ["o-001", "o-003"],
  "duplicateObsIds": []
}
```

### 乐观并发：`expectedHeadObservationId` 与 `STALE_CHAIN_HEAD`

更正记录可携带 `expectedHeadObservationId`，声明客户端认为的当前链头 obsId。服务端在 `SELECT ... FOR UPDATE` 锁住链根并读出最新链头后校验：

- 若链头 obsId 与声明一致 → 追加新版本；
- 若链已被其他更正推进 → 返回 **409**，错误码 `STALE_CHAIN_HEAD`，并在响应体 `currentHead` 中带回**当前链头**，客户端据此 rebase 后重试。

`o-005`、`o-006` 并发以 `o-003` 为预期链头提交时，只有一个成功（链头变为自己），另一个收到 `STALE_CHAIN_HEAD` 以及赢家的观测作为 `currentHead`。校正链始终是一条线性链，不会产生分叉。

```jsonc
// POST /stations/station-cd-17/observations/batch
{
  "batchId": "batch-20260801-003",
  "observations": [
    { /* o-004 迟到雨量 */ },
    {
      "obsId": "o-005",
      "value": 4.76,
      "unit": "m",
      "correctsObsId": "o-003",
      "expectedHeadObservationId": "o-003"
    }
  ]
}
```

### 批次幂等：`batchId`

请求体顶层可选 `batchId`（如 `batch-20260801-003`）：

- **相同 batchId + 完全相同载荷**：回放首次结果（不重复落库）。载荷经规范化后 SHA-256 哈希比对，数组/字段顺序不影响判定。
- **相同 batchId + 不同载荷**：返回 **409**，错误码 `BATCH_ID_CONFLICT`，提示 token 冲突。
- 并发同 batchId 请求通过 PostgreSQL 事务级咨询锁串行化，保证恰好处理一次。

### 查询参数（列表）

| 参数 | 说明 |
| --- | --- |
| `from` / `to` | 原始观测采集时间窗（含边界，ISO 8601） |
| `token` | 上一页返回的断点 token |
| `limit` | 每页条数（1–1000，默认 `PAGE_SIZE`） |
| `includeHistory` | `true` 时为每条记录附带完整 `versions` 历史 |

响应中的 `nextToken` 始终指向上次交付的最后一条记录，可同时用于翻页和持续轮询新数据；当返回条数少于 `limit` 时表示已追到最新。

---

## 关键语义说明（针对测试场景）

### 1. 整批原子失败 vs 逐条返回

**采用整批原子（all-or-nothing）语义。** 整个批次运行在单个数据库事务中：

- 任意一条记录非法（断链引用、内容冲突的重复、单位不匹配、环检测等）→ 整个事务回滚，**本批全部记录都不会落库**。
- 唯一被“容忍”的是**完全相同的重复记录**（幂等重传），会计入 `duplicatesSkipped` 并继续提交。

这种语义最适合水雨情补传：下游“边写边查不能漏数据”，要么整批可见、要么整批不可见，不会读到半批半成品。

### 2. 并发更正只形成一条确定的有效链

两个请求并发更正同一观测时：

1. 每个更正事务先对校正链根行执行 `SELECT ... FOR UPDATE`，从而**串行化**对同一链的追加；
2. 拿到锁后重新读取当前链头（Read Committed 下能看到已提交的新版本），追加到链尾并 `version + 1`；
3. 结果是一条线性、确定的链（版本号连续、`correctsId` 逐级指向前一版本），不会产生分叉。

### 3. 边写边查不漏、不重、不混版本

- 分页游标基于内部**单调自增 id**，任何新写入（包括迟到的更正）都有更大的 id，下一页必然能读到，不会漏项。
- 已交付的 id 不会再次出现在后续页，不会重复。
- 读操作使用 `REPEATABLE READ` 快照隔离，“最新版本投影”通过单条 SQL 的 `DISTINCT ON (root_id) ... ORDER BY root_id, version DESC` 一次性计算，单次请求内不会出现新旧版本混合的状态。
- 时间窗按**根（原始）观测的采集时间**过滤，因此对旧观测的更正仍落在原始时间窗内，且总是返回最新值。

### 4. 乱序、链式更正、断链

- **乱序**：批量内通过拓扑排序解析更正依赖，被更正目标在同一批中晚到时也能正确建链。
- **链式更正**：支持多跳（A→B→C），可跨批次。
- **断链引用**：`correctsObsId` 指向不存在的观测时整批失败（400）。

---

## 自动化测试

测试位于 `test/`：

- `hydrometric.e2e-spec.ts`：站点、两批场景、原子失败、乱序、链式更正、并发更正、断点分页、时间窗、历史展开。
- `concurrency.e2e-spec.ts`：`STALE_CHAIN_HEAD` 乐观并发（含 o-005/o-006 并发只有一个成功）、`batchId` 幂等回放/冲突/并发回放、线性链不变。
- `stress.e2e-spec.ts`：千条批次（重复+乱序+链式更正）、末尾断链整批回滚、持续写入并发分页的一致性。

```bash
npm test
```

当前测试结果：**25 个用例全部通过**。

---

## 项目结构

```
src/
  common/
    breakpoint-token.ts        # 断点 token 编解码（base64url 游标）
    payload-hash.ts            # 批次载荷 SHA-256 规范化哈希
    errors/
      stale-chain-head.exception.ts   # STALE_CHAIN_HEAD (409)
      batch-id-conflict.exception.ts  # BATCH_ID_CONFLICT (409)
  prisma/
    prisma.module.ts
    prisma.service.ts          # Prisma Client 封装
  station/
    station.controller.ts
    station.service.ts
    station.repository.ts      # 仅有的 Prisma 访问层
    dto/
  observation/
    observation.controller.ts
    observation.service.ts     # 批量写入/查询/乐观并发/batchId 幂等
    observation.repository.ts  # 校正链、FOR UPDATE、咨询锁、DISTINCT ON 等 SQL
    dto/
  app.module.ts
  main.ts                      # 启动、校验管道、Swagger、body 限制
prisma/
  schema.prisma
  migrations/
  seed.ts                      # station-cd-17 + o-001..o-005 + batch-20260801-003
test/
  hydrometric.e2e-spec.ts
  concurrency.e2e-spec.ts
  stress.e2e-spec.ts
  test-utils.ts
```
