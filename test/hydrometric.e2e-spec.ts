import { INestApplication } from '@nestjs/common';
import { PrismaClient, StationType } from '@prisma/client';
import type { Server } from 'http';
import request from 'supertest';
import { closeApp, createTestApp, resetDatabase } from './test-utils';

const STATION = 'station-cd-17';

function rainfall(obsId: string, value: number, extra: Partial<Record<string, unknown>> = {}) {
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

function waterLevel(obsId: string, value: number, extra: Partial<Record<string, unknown>> = {}) {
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

describe('Hydrometric event store (e2e)', () => {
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
      .send({ id: STATION, name: '成都 17 号', type: StationType.WATER_LEVEL });
  });

  afterAll(async () => {
    await closeApp(app, prisma);
  });

  describe('station management', () => {
    it('creates and retrieves a station', async () => {
      const res = await request(server).get(`/stations/${STATION}`);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(STATION);
    });

    it('rejects duplicate station with 409', async () => {
      const res = await request(server)
        .post('/stations')
        .send({ id: STATION, type: StationType.RAINFALL });
      expect(res.status).toBe(409);
    });
  });

  describe('scenario: first and second batch', () => {
    it('ingests originals, skips duplicate, appends correction and returns latest', async () => {
      const first = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [rainfall('o-001', 21.4), waterLevel('o-002', 4.82)] });
      expect(first.status).toBe(200);
      expect(first.body.inserted).toBe(2);
      expect(first.body.duplicatesSkipped).toBe(0);

      const second = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rainfall('o-001', 21.4),
            waterLevel('o-003', 4.79, {
              correctsObsId: 'o-002',
              receivedAt: '2026-08-01T11:30:00.000Z',
            }),
          ],
        });
      expect(second.status).toBe(200);
      expect(second.body.inserted).toBe(1);
      expect(second.body.duplicatesSkipped).toBe(1);
      expect(second.body.correctionsAppended).toBe(1);

      const list = await request(server).get(`/stations/${STATION}/observations`);
      expect(list.status).toBe(200);
      const items = list.body.items as Array<{ obsId: string; value: number; version: number; unit: string }>;
      expect(items).toHaveLength(2);
      const corrected = items.find((i) => i.obsId === 'o-003');
      expect(corrected).toBeDefined();
      expect(corrected!.value).toBe(4.79);
      expect(corrected!.version).toBe(2);
    });

    it('current value returns the most recent latest-version observation', async () => {
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [rainfall('o-001', 21.4), waterLevel('o-002', 4.82)] });
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            waterLevel('o-003', 4.79, { correctsObsId: 'o-002' }),
          ],
        });
      const res = await request(server).get(`/stations/${STATION}/observations/current`);
      expect(res.status).toBe(200);
      expect(res.body.value).toBe(4.79);
      expect(res.body.version).toBe(2);
    });

    it('history returns the full chain with original preserved', async () => {
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [waterLevel('o-002', 4.82)] });
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [waterLevel('o-003', 4.79, { correctsObsId: 'o-002' })] });
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [waterLevel('o-004', 4.77, { correctsObsId: 'o-003' })] });

      const res = await request(server).get(
        `/stations/${STATION}/observations/o-002/history`,
      );
      expect(res.status).toBe(200);
      const versions = res.body.versions as Array<{ obsId: string; value: number; version: number; correctsId: string | null }>;
      expect(versions).toHaveLength(3);
      expect(versions.map((v) => v.value)).toEqual([4.82, 4.79, 4.77]);
      expect(versions.map((v) => v.version)).toEqual([1, 2, 3]);
      expect(versions[0].correctsId).toBeNull();
      expect(versions[1].correctsId).not.toBeNull();
    });
  });

  describe('atomic batch failure', () => {
    it('rolls back the entire batch when a correction references a missing observation (broken chain)', async () => {
      const before = await prisma.observation.count();
      const res = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rainfall('o-100', 1.0),
            waterLevel('o-101', 2.0, { correctsObsId: 'does-not-exist' }),
          ],
        });
      expect(res.status).toBe(400);
      const after = await prisma.observation.count();
      expect(after).toBe(before);
    });

    it('rolls back when a duplicate arrives with different content', async () => {
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [rainfall('o-200', 1.0)] });
      const res = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [rainfall('o-200', 9.9)] });
      expect(res.status).toBe(400);
      const row = await prisma.observation.findUnique({
        where: { stationId_obsId: { stationId: STATION, obsId: 'o-200' } },
      });
      expect(Number(row!.value)).toBe(1.0);
    });
  });

  describe('out-of-order and chain corrections within a batch', () => {
    it('resolves corrections targeting other records in the same batch regardless of order', async () => {
      const res = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            waterLevel('o-003', 4.79, { correctsObsId: 'o-002' }),
            waterLevel('o-002', 4.82),
          ],
        });
      expect(res.status).toBe(200);
      expect(res.body.inserted).toBe(2);
      const chain = await request(server).get(
        `/stations/${STATION}/observations/o-002/history`,
      );
      expect(chain.body.versions).toHaveLength(2);
      expect(chain.body.versions[0].value).toBe(4.82);
      expect(chain.body.versions[1].value).toBe(4.79);
    });

    it('supports multi-hop corrections in one batch', async () => {
      const res = await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            waterLevel('a', 1.0),
            waterLevel('c', 3.0, { correctsObsId: 'b' }),
            waterLevel('b', 2.0, { correctsObsId: 'a' }),
          ],
        });
      expect(res.status).toBe(200);
      const history = await request(server).get(
        `/stations/${STATION}/observations/a/history`,
      );
      expect(history.body.versions.map((v: { value: number }) => v.value)).toEqual([1, 2, 3]);
    });
  });

  describe('concurrent corrections form one deterministic chain', () => {
    it('two concurrent corrections to the same observation both succeed and form a linear chain', async () => {
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [waterLevel('orig', 1.0)] });

      const [r1, r2] = await Promise.all([
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ observations: [waterLevel('corr-a', 1.1, { correctsObsId: 'orig' })] }),
        request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ observations: [waterLevel('corr-b', 1.2, { correctsObsId: 'orig' })] }),
      ]);
      expect([r1.status, r2.status]).toContain(200);

      const history = await request(server).get(
        `/stations/${STATION}/observations/orig/history`,
      );
      expect(history.status).toBe(200);
      const versions = history.body.versions as Array<{ version: number; obsId: string; correctsId: string | null; id: string }>;
      // One linear chain: 3 versions, no branches.
      expect(versions).toHaveLength(3);
      expect(versions.map((v) => v.version)).toEqual([1, 2, 3]);
      expect(versions[1].correctsId).toBe(versions[0].id);
      expect(versions[2].correctsId).toBe(versions[1].id);

      const list = await request(server).get(`/stations/${STATION}/observations`);
      const current = list.body.items.find(
        (i: { version: number }) => i.version === 3,
      );
      expect(current).toBeDefined();
    });
  });

  describe('breakpoint token pagination does not lose or duplicate data', () => {
    it('paginates through all heads using tokens and returns each chain once', async () => {
      const payload = [];
      for (let i = 0; i < 25; i++) {
        payload.push(rainfall(`r-${i}`, i, { collectedAt: `2026-08-01T10:${String(i).padStart(2, '0')}:00.000Z` }));
      }
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: payload });

      const seen = new Set<string>();
      let token: string | undefined;
      let pages = 0;
      let hasMore = true;
      do {
        const url = `/stations/${STATION}/observations?limit=10${token ? `&token=${encodeURIComponent(token)}` : ''}`;
        const res = await request(server).get(url);
        expect(res.status).toBe(200);
        const items = res.body.items as Array<{ obsId: string }>;
        for (const item of items) {
          expect(seen.has(item.obsId)).toBe(false);
          seen.add(item.obsId);
        }
        token = res.body.nextToken as string | undefined;
        pages += 1;
        // A short page means we have caught up; nextToken still points past the
        // last item for polling, but pagination is complete.
        hasMore = items.length === 10;
      } while (hasMore && token);
      expect(seen.size).toBe(25);
      expect(pages).toBe(3);
    });

    it('incremental token catches corrections that arrive after the first page', async () => {
      for (let i = 0; i < 5; i++) {
        await request(server)
          .post(`/stations/${STATION}/observations/batch`)
          .send({ observations: [rainfall(`p-${i}`, i)] });
      }
      const first = await request(server).get(
        `/stations/${STATION}/observations?limit=3`,
      );
      expect(first.body.items).toHaveLength(3);
      const token = first.body.nextToken as string;

      // A new correction arrives while the client is paging.
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [rainfall('late', 9.0, { correctsObsId: 'p-1' })] });

      const rest = await request(server).get(
        `/stations/${STATION}/observations?limit=100&token=${encodeURIComponent(token)}`,
      );
      const ids = (rest.body.items as Array<{ obsId: string }>).map((i) => i.obsId);
      // The late correction head is included (its internal id is larger than the cursor).
      expect(ids).toContain('late');
      // The corrected original p-1 does not duplicate as a separate head.
      expect(ids.filter((x) => x === 'p-1' || x === 'late')).toEqual(['late']);
    });

    it('rejects an invalid breakpoint token with 400', async () => {
      const res = await request(server).get(
        `/stations/${STATION}/observations?token=not-a-token`,
      );
      expect(res.status).toBe(400);
    });
  });

  describe('time window query', () => {
    it('filters by the original collectedAt and returns latest versions', async () => {
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rainfall('early', 1, { collectedAt: '2026-08-01T08:00:00.000Z' }),
            rainfall('mid', 2, { collectedAt: '2026-08-01T12:00:00.000Z' }),
            rainfall('late', 3, { collectedAt: '2026-08-01T18:00:00.000Z' }),
          ],
        });
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({
          observations: [
            rainfall('mid-fix', 2.5, {
              correctsObsId: 'mid',
              collectedAt: '2026-08-02T00:00:00.000Z',
            }),
          ],
        });

      const res = await request(server)
        .get(`/stations/${STATION}/observations?from=2026-08-01T11:00:00.000Z&to=2026-08-01T13:00:00.000Z`);
      const ids = (res.body.items as Array<{ obsId: string; value: number }>).map((i) => i.obsId);
      expect(ids).toEqual(['mid-fix']);
      expect(res.body.items[0].value).toBe(2.5);
    });
  });

  describe('includeHistory expansion', () => {
    it('returns full chains for each head when requested', async () => {
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [waterLevel('h', 1.0)] });
      await request(server)
        .post(`/stations/${STATION}/observations/batch`)
        .send({ observations: [waterLevel('h2', 1.5, { correctsObsId: 'h' })] });
      const res = await request(server).get(
        `/stations/${STATION}/observations?includeHistory=true`,
      );
      const item = res.body.items[0] as { versions: unknown[] };
      expect(item.versions).toHaveLength(2);
    });
  });
});
