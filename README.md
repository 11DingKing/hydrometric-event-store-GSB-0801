# Hydrometric Event Store

A water/rain (hydrometric) **time-series event service** built with Node.js 22 LTS,
NestJS 10, Prisma 5 and PostgreSQL. It handles the realities of unreliable gauge
networks: large replayed batches full of duplicates and out-of-order rows,
repeated corrections of old observations, and downstream readers that query while
writes are still streaming in.

## Contents
- [What it guarantees](#what-it-guarantees)
- [Data model](#data-model)
- [API](#api)
- [Native setup](#native-setup)
- [Type-check, build, test, start](#type-check-build-test-start)
- [Worked scenario](#worked-scenario)

## What it guarantees

These are the explicit answers to the hard questions in the brief.

### 1. Ingest is per-record, not whole-batch atomic
A batch of 1000 rows with duplicates, reordering, chained corrections and
dangling references is processed **record by record**, each in its **own
transaction**. A mid-batch failure affects only that record. The response
returns a status for **every** record so the client can resend exactly what did
not land:

| outcome     | meaning |
|-------------|---------|
| `applied`   | original or correction written |
| `duplicate` | `(stationId, observationId)` already stored — idempotent no-op |
| `conflict`  | a correction lost a race; its target was already superseded (no expected head given) |
| `STALE_CHAIN_HEAD` | a correction carried `expectedHeadObservationId` but the lineage head had already advanced; the result includes `currentHead` so the client can rebase |
| `rejected`  | well-formed but not applicable (e.g. dangling correction target) |
| `error`     | unexpected per-record failure |

Rationale: aborting a whole batch on lossy networks amplifies re-sends and stalls
progress. Idempotency keys (the observation id) make replays safe.

### 1b. Batch-level idempotency (`batchId`)
A batch may carry an optional `batchId`. It is a whole-batch idempotency key
backed by the `ingest_batches` ledger (unique `batchId` + stored payload hash):
- **same `batchId` + identical payload** → the first stored result is replayed
  (`replayed: true`), nothing is re-applied;
- **same `batchId` + different payload** → `409` token conflict;
- concurrent claims of the same `batchId` are resolved by the unique key — one
  processes, the rest replay or conflict.

### 1c. Optimistic concurrency for corrections (`expectedHeadObservationId`)
A correction may assert the observation id it believes is the **current head** of
the target lineage. If two requests both correct head `o-003` concurrently, the
DB-level `UNIQUE (stationId, correctsObservationId)` plus the serializable
supersede lets exactly **one** win (`applied`); the other returns
`STALE_CHAIN_HEAD` with the real `currentHead`. Late arrivals (an observation
collected earlier but received later, e.g. `o-004`) are ordinary originals — the
independent `collectedAt`/`receivedAt` are stored verbatim.

### 1d. Rebase-retry after `STALE_CHAIN_HEAD`
The recommended client loop for a lost correction: read `currentHead` from the
`STALE_CHAIN_HEAD` result and resubmit the correction pointing
`correctsObservationId` / `expectedHeadObservationId` at that
`<winnerObservationId>`. This extends the same chain (`head -> winner -> retry`)
instead of forking it. A correction whose `correctsObservationId` equals its own
`observationId` is `rejected` (cycle guard), so retries can never close a loop.

### 1e. Cumulative rainfall (`aggregate-0801-01`)
`GET …/observations/rainfall/cumulative` sums rainfall over **collection time**
using only the **valid (current-tip) version of each correction chain**:
- a corrected reading is counted once at its latest value; superseded versions
  never contribute (no double counting);
- results are ordered by `collectedAt`, so a late-arriving reading (e.g. `o-004`,
  collected 07:50Z but received 09:20Z) lands in its correct position and is
  never skipped;
- replaying an already-stored batch (duplicate observation ids) adds nothing to
  the total, and paging with a previously issued cursor keeps working because
  the keyset `seq` is append-only.

Each bucket carries the contributing `observationId`, its `collectedAt`, its
`value`, and the `runningTotal`; the response also returns `count`, `total`, and
`unit`. Sums use `Prisma.Decimal` for exact arithmetic.

### 2. Observations are immutable; corrections form a single deterministic chain
Every row is append-only. A correction is a **new** row whose
`correctsObservationId` points at the exact version it supersedes, and the
predecessor's `supersededBy` is set to the new id — a linear
`original -> correction -> correction …` chain.

Two DB-level unique indexes enforce this:
- `UNIQUE (stationId, observationId)` — the client id is the idempotency key.
- `UNIQUE (stationId, correctsObservationId)` — a version can be corrected **at
  most once**, so the chain **cannot fork**.

### 3. Concurrent corrections of the same observation → exactly one valid chain
`applyCorrection` runs a `SERIALIZABLE` transaction that (a) conditionally sets
`supersededBy` on the target *only while it is still a tip* (`updateMany … WHERE
supersededBy IS NULL`) and (b) inserts the successor. If two requests correct the
same version, exactly one commits (`applied`); the other updates 0 rows or hits
the unique index and returns `conflict`. Result: one deterministic chain.

### 4. No torn reads during live writes
The supersede + insert happen in one transaction, so a concurrent reader sees
either the old tip or the new tip — never both valid, never neither.

### 5. Time-window paging never drops / duplicates / mixes versions
Pagination is **keyset** on a monotonic `seq` (`BIGSERIAL`). Writers only append
higher `seq`, so paging during ingest can't skip or repeat rows. Cursors are
opaque (base64url). `view=latest` (default) filters `supersededBy IS NULL` so a
page is never a mix of superseded and current versions; `view=all` returns full
history.

## Data model

Fixed mandatory fields on every observation: **station id, observation id,
collected-at, received-at, value, unit** (plus `measurementType`). Correction
bookkeeping: `correctsObservationId`, `supersededBy`. Transport: `resumeToken`
(breakpoint token). Ordering: `seq`.

`collectedAt` (sensor sample time) and `receivedAt` (server ingest time) are
independent and stored verbatim. See [prisma/schema.prisma](prisma/schema.prisma).

## API

OpenAPI/Swagger UI is served at **`/docs`**; the raw spec is at **`/docs-json`**.

| Method & path | Purpose |
|---|---|
| `POST /stations` | create a station |
| `GET /stations` | list stations |
| `GET /stations/:id` | get one station |
| `POST /stations/:stationId/observations/batch` | batch ingest (per-record results; optional `batchId` for whole-batch idempotency) |
| `GET /stations/:stationId/observations/rainfall/cumulative?from&to` | cumulative rainfall (`aggregate-0801-01`) by collection time over valid tips |
| `GET /stations/:stationId/observations?from&to&view&cursor&limit` | keyset time-window query |
| `GET /stations/:stationId/observations/:observationId/current` | current valid version of a lineage |
| `GET /stations/:stationId/observations/:observationId/history` | full version history |

`view` ∈ `latest` (default) \| `all`. `limit` 1–1000 (default 100). `cursor` is
the opaque `nextCursor` from the previous page (`null` when exhausted).

## Native setup

Requirements: **Node.js ≥ 22 LTS**, **PostgreSQL ≥ 14**.

```bash
# 1. install deps
npm install

# 2. configure the database connection
cp .env.example .env
# edit DATABASE_URL, e.g.
#   postgresql://USER:PASSWORD@localhost:5432/hydrometric?schema=public

# 3. create the database (if it does not exist)
createdb hydrometric

# 4. generate the Prisma client and apply migrations
npm run prisma:generate
npm run prisma:migrate         # prisma migrate deploy (production-style)
# for local iteration use: npm run prisma:migrate:dev
```

## Type-check, build, test, start

```bash
# strict TypeScript type-check (no emit)
npm run typecheck

# compile to dist/
npm run build

# unit tests (no database needed)
npm test

# end-to-end tests (needs a reachable PostgreSQL in DATABASE_URL)
#   the suite resets its own data; point it at a disposable DB
npm run test:e2e

# run
npm run start          # dev
npm run start:dev      # watch mode
npm run start:prod     # node dist/main.js  (after build)
```

The service listens on `PORT` (default `3000`). Swagger UI: `http://localhost:3000/docs`.

### Code quality constraints enforced
- `tsconfig.json` has `strict: true` plus `noImplicitAny`,
  `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, etc.
- No `any` in business code.
- All database access goes through the Prisma **repository layer**
  ([stations.repository.ts](src/stations/stations.repository.ts),
  [observations.repository.ts](src/observations/observations.repository.ts)); no
  service or controller touches Prisma/SQL directly.

## Worked scenario

The exact scenario from the brief (also covered by
[test/app.e2e-spec.ts](test/app.e2e-spec.ts)):

```bash
BASE=http://localhost:3000

# create station-cd-17
curl -s -X POST $BASE/stations -H 'content-type: application/json' \
  -d '{"id":"station-cd-17","name":"Chengdu Gauge 17"}'

# batch 1: rainfall o-001 (21.4 mm) + water level o-002 (4.82 m)
curl -s -X POST $BASE/stations/station-cd-17/observations/batch \
  -H 'content-type: application/json' -d '{
    "observations": [
      {"observationId":"o-001","measurementType":"RAINFALL","value":21.4,"unit":"mm",
       "collectedAt":"2026-08-01T09:00:00.000Z","receivedAt":"2026-08-01T09:05:00.000Z",
       "resumeToken":"tkn-batch-1"},
      {"observationId":"o-002","measurementType":"WATER_LEVEL","value":4.82,"unit":"m",
       "collectedAt":"2026-08-01T09:00:00.000Z","receivedAt":"2026-08-01T09:05:01.000Z",
       "resumeToken":"tkn-batch-1"}
    ]}'

# batch 2: duplicate o-001 + o-003 corrects o-002 to 4.79 m (independent times/token)
curl -s -X POST $BASE/stations/station-cd-17/observations/batch \
  -H 'content-type: application/json' -d '{
    "observations": [
      {"observationId":"o-001","measurementType":"RAINFALL","value":21.4,"unit":"mm",
       "collectedAt":"2026-08-01T09:00:00.000Z","receivedAt":"2026-08-01T09:05:00.000Z"},
      {"observationId":"o-003","measurementType":"WATER_LEVEL","value":4.79,"unit":"m",
       "correctsObservationId":"o-002",
       "collectedAt":"2026-08-01T09:00:30.000Z","receivedAt":"2026-08-01T09:10:00.000Z",
       "resumeToken":"tkn-batch-2"}
    ]}'
# => { applied: 1, duplicates: 1, ... }

# current value of the o-002 lineage is now o-003 = 4.79 m
curl -s $BASE/stations/station-cd-17/observations/o-002/current

# full history: original 4.82 (supersededBy o-003) + correction 4.79
curl -s $BASE/stations/station-cd-17/observations/o-002/history

# latest window query: contains o-001 and o-003, never the superseded o-002
curl -s "$BASE/stations/station-cd-17/observations?view=latest"

# batch 3 (batch-20260801-003): late-arriving o-004 + o-005 corrects head o-003 -> 4.76 m
curl -s -X POST $BASE/stations/station-cd-17/observations/batch \
  -H 'content-type: application/json' -d '{
    "batchId":"batch-20260801-003",
    "observations": [
      {"observationId":"o-004","measurementType":"RAINFALL","value":3.2,"unit":"mm",
       "collectedAt":"2026-08-01T07:50:00.000Z","receivedAt":"2026-08-01T09:20:00.000Z",
       "resumeToken":"tkn-batch-3"},
      {"observationId":"o-005","measurementType":"WATER_LEVEL","value":4.76,"unit":"m",
       "correctsObservationId":"o-003","expectedHeadObservationId":"o-003",
       "collectedAt":"2026-08-01T09:00:30.000Z","receivedAt":"2026-08-01T09:20:00.000Z",
       "resumeToken":"tkn-batch-3"}
    ]}'
# => { applied: 2, staleChainHeads: 0, ... }

# replay: same batchId + same payload -> replayed:true, nothing re-applied
# token conflict: same batchId + different payload -> HTTP 409

# concurrent corrections both asserting expectedHeadObservationId=o-003:
# exactly one applies, the other returns { outcome: "STALE_CHAIN_HEAD", currentHead: "o-005" }

# rebase-retry the loser against the returned winner (extends the chain, no fork):
#   resubmit with correctsObservationId = expectedHeadObservationId = <winnerObservationId>

# cumulative rainfall by collection time (valid tips only; o-004 counted at 07:50Z, o-002/o-005 excluded)
curl -s "$BASE/stations/station-cd-17/observations/rainfall/cumulative"
# => { aggregateId:"aggregate-0801-01", count, total, unit:"mm", buckets:[{observationId,collectedAt,value,runningTotal}, ...] }
```
