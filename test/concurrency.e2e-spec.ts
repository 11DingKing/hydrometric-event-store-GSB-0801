import { INestApplication } from '@nestjs/common';
import { PrismaClient, StationType } from '@prisma/client';
import type { Server } from 'http';
import request from 'supertest';
import { closeApp, createTestApp, resetDatabase } from './test-utils';

const STATION = 'station-optlock';

function correction(obsId: string, value: number, correctsObsId: string, expectedHeadObservationId: string) {
  return {
    obsId,
    value,
    unit: 'm',
    collectedAt: '2026-08-01T10:00:00.000Z',
    receivedAt: '2026-08-01T12:00:00.000Z',
    breakpointToken: `bp-${obsId}`,
    correctsObsId,
    expectedHeadObservationId,
  };
}

describe('Optimistic concurrency (STALE_CHAIN_HEAD) and batchId idempotency', () => {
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
    // Seed the base chain: orig (v1) -> fix-a (v2) so the current head is fix-a.
    await request(server)
      .post(`/stations/${STATION}/observations/batch`)
      .send({
        observations: [
          {
            obsId: 'orig',
            value: 1.0,
            unit: 'm',
            collectedAt: '2026-08-01T10:00:00.000Z',
            receivedAt: '2026-08-01T10:05:00.000Z',
          },
        ],
      });
    await request(server)
      .post(`/stations/${STATION}/observations/batch`)
      .send({
        observations: [
          correction('fix-a', 1.1, 'orig', 'orig'),
        ],
      });
  });

  afterAll(async () => {
    await closeApp(app, prisma);
  });

  describe('STALE_CHAIN_HEAD', () => {
    it('accepts a correction whose expected head matches the current head', async () => {
      const res = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [correction('fix-b', 1.2, 'fix-a', 'fix-a')] });
      expect(res.status).toBe(200);
      expect(res.body.correctionsAppended).toBe(1);

      const history = await request(server).get(
        `/stations/${STATION}/observations/orig/history`,
      );
      expect(history.body.versions.map((v: { obsId: string; version: number }) => [v.obsId, v.version])).toEqual([
        ['orig', 1],
        ['fix-a', 2],
        ['fix-b', 3],
      ]);
    });

    it('rejects a correction whose expected head is stale and returns the current head', async () => {
      // Client still thinks the head is orig, but fix-a already advanced it.
      const res = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [correction('fix-stale', 9.9, 'orig', 'orig')] });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('STALE_CHAIN_HEAD');
      expect(res.body.currentHead.obsId).toBe('fix-a');
      expect(res.body.currentHead.version).toBe(2);
      expect(res.body.currentHead.value).toBe(1.1);

      // The stale correction must NOT have been inserted; chain is unchanged.
      const history = await request(server).get(
        `/stations/${STATION}/observations/orig/history`,
      );
      expect(history.body.versions).toHaveLength(2);
    });

    it('concurrent corrections expecting the same head: exactly one succeeds, the other gets STALE_CHAIN_HEAD', async () => {
      // Both o-005 and o-006 believe fix-a is the head and try to correct it.
      const [r1, r2] = await Promise.all([
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ observations: [correction('o-005', 1.21, 'fix-a', 'fix-a')] }),
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ observations: [correction('o-006', 1.22, 'fix-a', 'fix-a')] }),
      ]);

      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      // Exactly one 200 and one 409 (order is nondeterministic).
      expect(statuses).toEqual([200, 409]);

      const ok = r1.status === 200 ? r1 : r2;
      const stale = r1.status === 409 ? r1 : r2;
      expect(ok.body.inserted).toBe(1);
      expect(stale.body.error).toBe('STALE_CHAIN_HEAD');
      // The loser is told the actual current head (the winner's observation).
      expect(['o-005', 'o-006']).toContain(stale.body.currentHead.obsId);
      expect(stale.body.currentHead.version).toBe(3);

      // The chain remains a single linear chain of exactly 3 versions.
      const history = await request(server).get(
        `/stations/${STATION}/observations/orig/history`,
      );
      const versions = history.body.versions as Array<{ obsId: string; version: number; correctsId: string | null; id: string }>;
      expect(versions).toHaveLength(3);
      expect(versions.map((v) => v.version)).toEqual([1, 2, 3]);
      expect(versions[2].correctsId).toBe(versions[1].id);
    });
  });

  describe('batchId idempotency', () => {
    const payload = {
      observations: [
        {
          obsId: 'idem-1',
          value: 5.5,
          unit: 'm',
          collectedAt: '2026-08-01T10:00:00.000Z',
          receivedAt: '2026-08-01T10:05:00.000Z',
        },
      ],
    };

    it('replays the first result for an identical payload with the same batchId', async () => {
      const first = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ ...payload, batchId: 'batch-replay-1' });
      expect(first.status).toBe(200);
      expect(first.body.inserted).toBe(1);

      const second = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ ...payload, batchId: 'batch-replay-1' });
      expect(second.status).toBe(200);
      expect(second.body).toEqual(first.body);

      // Only one row was actually inserted (the replay did not duplicate).
      const count = await prisma.observation.count({
        where: { stationId: STATION, obsId: 'idem-1' },
      });
      expect(count).toBe(1);
    });

    it('rejects a different payload reusing the same batchId with BATCH_ID_CONFLICT', async () => {
      const first = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ ...payload, batchId: 'batch-conflict-1' });
      expect(first.status).toBe(200);

      const tampered = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          batchId: 'batch-conflict-1',
          observations: [
            { ...payload.observations[0], value: 9.99 },
          ],
        });
      expect(tampered.status).toBe(409);
      expect(tampered.body.error).toBe('BATCH_ID_CONFLICT');
    });

    it('concurrent identical replays with the same batchId both return the same result and insert once', async () => {
      const [a, b] = await Promise.all([
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ ...payload, batchId: 'batch-concurrent-1' }),
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ ...payload, batchId: 'batch-concurrent-1' }),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(a.body).toEqual(b.body);

      const count = await prisma.observation.count({
        where: { stationId: STATION, obsId: 'idem-1' },
      });
      expect(count).toBe(1);
    });
  });

  describe('default view and full history stay linear after corrections', () => {
    it('list returns only the latest head, history returns all versions in order', async () => {
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [correction('fix-b', 1.2, 'fix-a', 'fix-a')] });

      const list = await request(server).get(`/stations/${STATION}/observations`);
      const heads = list.body.items as Array<{ obsId: string; version: number; rootId: string }>;
      // One entry per logical observation: orig chain is represented solely by fix-b.
      const chainHeads = heads.filter((h) => h.rootId === heads.find((x) => x.obsId === 'fix-b')!.rootId);
      expect(chainHeads).toHaveLength(1);
      expect(chainHeads[0].obsId).toBe('fix-b');
      expect(chainHeads[0].version).toBe(3);

      const history = await request(server).get(
        `/stations/${STATION}/observations/orig/history`,
      );
      expect(history.body.versions.map((v: { obsId: string }) => v.obsId)).toEqual([
        'orig',
        'fix-a',
        'fix-b',
      ]);
    });
  });
});
