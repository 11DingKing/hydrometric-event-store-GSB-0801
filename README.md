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
| `conflict`  | a correction lost a race; its target was already superseded |
| `rejected`  | well-formed but not applicable (e.g. dangling correction target) |
| `error`     | unexpected per-record failure |

Rationale: aborting a whole batch on lossy networks amplifies re-sends and stalls
progress. Idempotency keys (the observation id) make replays safe.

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
| `POST /stations/:stationId/observations/batch` | batch ingest (per-record results) |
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
```
