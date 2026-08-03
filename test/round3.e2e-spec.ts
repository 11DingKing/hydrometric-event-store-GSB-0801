import { INestApplication } from '@nestjs/common';
import { PrismaClient, StationType } from '@prisma/client';
import type { Server } from 'http';
import request from 'supertest';
import { closeApp, createTestApp, resetDatabase } from './test-utils';

const STATION = 'station-r3';

function rain(obsId: string, value: number, extra: Record<string, unknown> = {}) {
  return {
    obsId,
    value,
    unit: 'mm',
    collectedAt: '2026-08-01T10:00:00.000Z',
    receivedAt: '2026-08-01T10:05:00.000Z',
    breakpointToken: `bp-${obsId}`,
    ...extra,
  };
}
function water(obsId: string, value: number, extra: Record<string, unknown> = {}) {
  return {
    obsId,
    value,
    unit: 'm',
    collectedAt: '2026-08-01T10:00:00.000Z',
    receivedAt: '2026-08-01T10:05:00.000Z',
    breakpointToken: `bp-${obsId}`,
    ...extra,
  };
}

describe('Round 3: stale-head retry, rainfall aggregate, and batch replay', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let server: Server;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = new PrismaClient();
    server = app.getHttpServer();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await request(server)
      .post('/stations')
      .send({ id: STATION, type: StationType.WATER_LEVEL });
  });

  afterAll(async () => {
    await closeApp(app, prisma);
  });

  describe('STALE_CHAIN_HEAD retry with winnerObservationId', () => {
    it('returns winnerObservationId on stale conflict and a retry rebasing onto it succeeds without a cycle', async () => {
      // Base chain orig (v1) -> a (v2), current head = a.
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [water('orig', 1.0)] });
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [water('a', 1.1, { correctsObsId: 'orig', expectedHeadObservationId: 'orig' })] });

      // Two concurrent corrections both expect head = a.
      const [r1, r2] = await Promise.all([
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ observations: [water('o-005', 1.21, { correctsObsId: 'orig', expectedHeadObservationId: 'a' })] }),
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ observations: [water('o-006', 1.22, { correctsObsId: 'orig', expectedHeadObservationId: 'a' })] }),
      ]);

      const ok = [r1, r2].find((r) => r.status === 200);
      const stale = [r1, r2].find((r) => r.status === 409);
      expect(ok).toBeDefined();
      expect(stale).toBeDefined();
      expect(stale!.body.error).toBe('STALE_CHAIN_HEAD');
      expect(stale!.body.winnerObservationId).toBe(stale!.body.currentHead.obsId);
      // The winner is one of o-005/o-006.
      expect(['o-005', 'o-006']).toContain(stale!.body.winnerObservationId);
      const winnerId = stale!.body.winnerObservationId as string;
      const loserId = winnerId === 'o-005' ? 'o-006' : 'o-005';

      // The loser retries, rebasing correctsObsId/expectedHead onto the winner.
      const retry = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            water(loserId, 1.3, {
              correctsObsId: winnerId,
              expectedHeadObservationId: winnerId,
            }),
          ],
        });
      expect(retry.status).toBe(200);
      expect(retry.body.correctionsAppended).toBe(1);

      // Final chain is linear orig -> a -> winner -> loser, no branches/cycles.
      const history = await request(server).get(
        `/stations/${STATION}/observations/orig/history`,
      );
      const versions = history.body.versions as Array<{
        obsId: string;
        version: number;
        correctsId: string | null;
        id: string;
      }>;
      expect(versions.map((v) => v.version)).toEqual([1, 2, 3, 4]);
      expect(versions.map((v) => v.obsId)).toEqual([
        'orig',
        'a',
        winnerId,
        loserId,
      ]);
      for (let i = 1; i < versions.length; i++) {
        expect(versions[i].correctsId).toBe(versions[i - 1].id);
      }
    });
  });

  describe('rainfall aggregate aggregate-0801-01', () => {
    beforeEach(async () => {
      // o-001: rainfall 21.4mm at 10:00Z; o-002: water level (excluded).
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rain('o-001', 21.4, { collectedAt: '2026-08-01T10:00:00.000Z', receivedAt: '2026-08-01T10:05:00.000Z' }),
            water('o-002', 4.82, { collectedAt: '2026-08-01T10:00:00.000Z', receivedAt: '2026-08-01T10:05:00.000Z' }),
          ],
        });
    });

    it('sums only latest valid rainfall versions, includes late o-004, excludes water level', async () => {
      // Late rainfall o-004 collected at 07:50Z must be included even though
      // it arrives after o-001.
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rain('o-004', 6.2, {
              collectedAt: '2026-08-01T07:50:00.000Z',
              receivedAt: '2026-08-01T09:20:00.000Z',
            }),
          ],
        });

      const res = await request(server)
        .get(`/stations/${STATION}/observations/aggregate/rainfall`)
        .query({
          aggregateId: 'aggregate-0801-01',
          from: '2026-08-01T00:00:00.000Z',
          to: '2026-08-02T00:00:00.000Z',
        });
      expect(res.status).toBe(200);
      expect(res.body.aggregateId).toBe('aggregate-0801-01');
      // 21.4 (o-001) + 6.2 (o-004) = 27.6; water level o-002 excluded.
      expect(res.body.total).toBeCloseTo(27.6, 4);
      expect(res.body.count).toBe(2);
      const ids = (res.body.items as Array<{ obsId: string; unit: string }>).map((i) => i.obsId);
      expect(ids).toContain('o-001');
      expect(ids).toContain('o-004');
      expect(ids).not.toContain('o-002');
    });

    it('uses the corrected value when a rainfall observation is corrected (no double counting)', async () => {
      // Correct o-001 from 21.4 to 20.0.
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rain('o-001-fix', 20.0, {
              correctsObsId: 'o-001',
              expectedHeadObservationId: 'o-001',
            }),
          ],
        });
      const res = await request(server)
        .get(`/stations/${STATION}/observations/aggregate/rainfall`)
        .query({ aggregateId: 'aggregate-0801-01' });
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(20.0);
      expect(res.body.count).toBe(1);
      expect(res.body.items[0].obsId).toBe('o-001-fix');
      expect(res.body.items[0].version).toBe(2);
    });
  });

  describe('batch-20260801-002 idempotent replay with old cursor', () => {
    it('replaying an already-seen batchId with the same payload returns the original result and inserts nothing', async () => {
      // Build the chain first then register a batch record by replaying
      // twice: first call processes, second must replay.
      const payload = {
        batchId: 'batch-20260801-002',
        observations: [
          rain('o-001', 21.4, { collectedAt: '2026-08-01T10:00:00.000Z', receivedAt: '2026-08-01T10:05:00.000Z' }),
          water('o-003', 4.79, {
            collectedAt: '2026-08-01T10:00:00.000Z',
            receivedAt: '2026-08-01T11:30:00.000Z',
            correctsObsId: 'o-002',
          }),
        ],
      };
      // Need o-002 to exist so the correction resolves.
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [water('o-002', 4.82)] });

      const first = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send(payload);
      expect(first.status).toBe(200);
      expect(first.body.inserted).toBe(2);

      // Replay with the same payload/batchId: o-001 duplicate skipped,
      // o-003 already exists -> identical stored result is returned.
      const replay = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send(payload);
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual(first.body);

      const obsCount = await prisma.observation.count({ where: { stationId: STATION } });
      expect(obsCount).toBe(3); // o-001, o-002, o-003 only
    });

    it('continuing from an old cursor after replay does not skip a late arrival (o-004) or duplicate heads', async () => {
      // Seed o-001 and an old cursor position (after o-001's head).
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [rain('early', 1.0, { collectedAt: '2026-08-01T06:00:00.000Z' }), rain('o-001', 21.4, { collectedAt: '2026-08-01T10:00:00.000Z' })] });

      // Capture a cursor after the first page (which contains 'early' and o-001).
      const page1 = await request(server)
        .get(`/stations/${STATION}/observations?limit=10`);
      const token = page1.body.nextToken as string;
      const seenOnPage1 = new Set((page1.body.items as Array<{ obsId: string }>).map((i) => i.obsId));

      // Replay batch-002 (idempotent, adds nothing new) AND insert a late o-004.
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          batchId: 'batch-20260801-002',
          observations: [
            rain('o-001', 21.4, { collectedAt: '2026-08-01T10:00:00.000Z', receivedAt: '2026-08-01T10:05:00.000Z' }),
          ],
        });
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rain('o-004', 6.2, {
              collectedAt: '2026-08-01T07:50:00.000Z',
              receivedAt: '2026-08-01T09:20:00.000Z',
            }),
          ],
        });

      // Continue from the old cursor: o-004 (higher internal id) must appear.
      const page2 = await request(server)
        .get(`/stations/${STATION}/observations?limit=10&token=${encodeURIComponent(token)}`);
      const page2Ids = (page2.body.items as Array<{ obsId: string }>).map((i) => i.obsId);
      expect(page2Ids).toContain('o-004');
      // No head already delivered on page 1 should reappear.
      for (const id of seenOnPage1) {
        expect(page2Ids).not.toContain(id);
      }

      // Full drain must contain every logical observation exactly once.
      const all = new Set<string>();
      let t: string | undefined;
      do {
        const res = await request(server)
          .get(`/stations/${STATION}/observations?limit=10${t ? `&token=${encodeURIComponent(t)}` : ''}`);
        for (const item of res.body.items as Array<{ obsId: string }>) {
          expect(all.has(item.obsId)).toBe(false);
          all.add(item.obsId);
        }
        t = res.body.nextToken as string | undefined;
      } while (t);
      expect(all.has('o-004')).toBe(true);
      expect(all.size).toBe(3); // early, o-001, o-004
    });
  });
});
