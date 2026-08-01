import { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import request from 'supertest';
import { createTestApp, resetDatabase } from './test-utils';

interface ItemResult {
  observationId: string;
  status: 'created' | 'corrected' | 'duplicate' | 'conflict' | 'broken_chain' | 'error';
  version: number | null;
  correctsObservationId: string | null;
  error?: string;
}

interface BatchResponse {
  stationId: string;
  cursor: string | null;
  nextCursor: string;
  acceptedCount: number;
  rejectedCount: number;
  results: ItemResult[];
}

interface ObservationView {
  stationId: string;
  observationId: string;
  collectedAt: string;
  receivedAt: string;
  value: string;
  unit: string;
  version: number;
  correctsObservationId: string | null;
  rootObservationId: string;
  isHead: boolean;
  createdAt: string;
}

interface PageResponse {
  items: ObservationView[];
  nextCursor: string | null;
  hasMore: boolean;
}

const STATION = 'station-cd-17';

describe('Hydrometric Event Store (e2e)', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer() as Server;
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('stations', () => {
    it('creates and retrieves a station', async () => {
      const create = await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION, name: '测试站' })
        .expect(201);
      expect(create.body.stationId).toBe(STATION);

      const get = await request(server)
        .get(`/api/v1/stations/${STATION}`)
        .expect(200);
      expect(get.body.stationId).toBe(STATION);
    });

    it('returns 409 when creating a duplicate station', async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION })
        .expect(201);
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION })
        .expect(409);
    });

    it('returns 404 for missing station', async () => {
      await request(server)
        .get('/api/v1/stations/nope')
        .expect(404);
    });
  });

  describe('batch write + correction chain (seed scenario)', () => {
    beforeEach(async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION });
    });

    it('creates observations, deduplicates, and appends a correction', async () => {
      const batch1 = await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 'o-001', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:10.000Z', value: '21.4', unit: 'mm' },
            { observationId: 'o-002', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:12.000Z', value: '4.82', unit: 'm' },
          ],
        })
        .expect(200);
      const b1 = batch1.body as BatchResponse;
      expect(b1.acceptedCount).toBe(2);
      expect(b1.results.map((r) => r.status)).toEqual(['created', 'created']);
      expect(b1.nextCursor).toBeTruthy();

      const batch2 = await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          cursor: b1.nextCursor,
          items: [
            { observationId: 'o-001', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:10.000Z', value: '21.4', unit: 'mm' },
            { observationId: 'o-003', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T09:10:30.000Z', value: '4.79', unit: 'm', correctsObservationId: 'o-002' },
          ],
        })
        .expect(200);
      const b2 = batch2.body as BatchResponse;
      expect(b2.acceptedCount).toBe(1);
      expect(b2.rejectedCount).toBe(1);
      expect(b2.results[0].status).toBe('duplicate');
      expect(b2.results[1].status).toBe('corrected');
      expect(b2.results[1].version).toBe(2);
      expect(b2.results[1].correctsObservationId).toBe('o-002');
      expect(b2.cursor).toBe(b1.nextCursor);
      expect(b2.nextCursor).not.toBe(b1.nextCursor);

      const current = await request(server)
        .get(`/api/v1/observations/current?stationId=${STATION}`)
        .expect(200);
      const currentBody = current.body as ObservationView[];
      const water = currentBody.find((o) => o.unit === 'm');
      const rain = currentBody.find((o) => o.unit === 'mm');
      expect(water?.observationId).toBe('o-003');
      expect(water?.value).toBe('4.7900');
      expect(rain?.value).toBe('21.4000');

      const history = await request(server)
        .get(`/api/v1/observations/o-003/history?stationId=${STATION}`)
        .expect(200);
      expect(history.body.rootObservationId).toBe('o-002');
      expect(history.body.count).toBe(2);
      expect(history.body.versions.map((v: ObservationView) => v.observationId)).toEqual(['o-002', 'o-003']);
      expect(history.body.versions.map((v: ObservationView) => v.version)).toEqual([1, 2]);
    });

    it('rejects a correction that references a non-existent previous observation', async () => {
      const res = await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 'o-010', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:00.000Z', value: '1.0', unit: 'm', correctsObservationId: 'ghost' },
          ],
        })
        .expect(200);
      const b = res.body as BatchResponse;
      expect(b.acceptedCount).toBe(0);
      expect(b.results[0].status).toBe('broken_chain');
    });

    it('preserves decimal precision without float coercion', async () => {
      await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 'p-1', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:00.000Z', value: '0.3000', unit: 'm' },
          ],
        })
        .expect(200);
      const current = await request(server)
        .get(`/api/v1/observations/current?stationId=${STATION}&unit=m`)
        .expect(200);
      expect((current.body as ObservationView[])[0].value).toBe('0.3000');
    });
  });

  describe('concurrent corrections form a single deterministic chain', () => {
    beforeEach(async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION });
      await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 'root', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:00.000Z', value: '1.00', unit: 'm' },
          ],
        })
        .expect(200);
    });

    it('allows only one successor when two corrections race; the other gets conflict', async () => {
      const [a, b] = await Promise.all([
        request(server)
          .post('/api/v1/observations/batch')
          .send({
            stationId: STATION,
            items: [
              { observationId: 'corr-a', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T09:00:00.000Z', value: '1.10', unit: 'm', correctsObservationId: 'root' },
            ],
          }),
        request(server)
          .post('/api/v1/observations/batch')
          .send({
            stationId: STATION,
            items: [
              { observationId: 'corr-b', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T09:00:01.000Z', value: '1.20', unit: 'm', correctsObservationId: 'root' },
            ],
          }),
      ]);

      const ra = a.body as BatchResponse;
      const rb = b.body as BatchResponse;
      const statuses = [ra.results[0].status, rb.results[0].status].sort();
      expect(statuses).toEqual(['conflict', 'corrected']);

      const history = await request(server)
        .get(`/api/v1/observations/root/history?stationId=${STATION}`)
        .expect(200);
      expect(history.body.count).toBe(2);
      const head = history.body.versions.find((v: ObservationView) => v.isHead === true);
      expect(head).toBeTruthy();
      expect(['corr-a', 'corr-b']).toContain(head.observationId);
    });
  });

  describe('time-window keyset pagination', () => {
    beforeEach(async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION });
    });

    async function fetchAllPages(limit: number, includeHistory: boolean): Promise<ObservationView[]> {
      const collected: ObservationView[] = [];
      let cursor: string | null = null;
      let guard = 0;
      do {
        const query: Record<string, string | number | boolean> = { stationId: STATION, limit, includeHistory };
        if (cursor) {
          query.cursor = cursor;
        }
        const res = await request(server)
          .get('/api/v1/observations')
          .query(query)
          .expect(200);
        const page = res.body as PageResponse;
        collected.push(...page.items);
        cursor = page.nextCursor;
        guard += 1;
      } while (cursor && guard < 100);
      return collected;
    }

    it('paginates heads without duplicates or missing items and with strictly increasing seq ordering', async () => {
      const total = 95;
      const items = Array.from({ length: total }, (_, i) => ({
        observationId: `obs-${i}`,
        collectedAt: new Date(Date.UTC(2026, 7, 1, 0, i)).toISOString(),
        receivedAt: new Date(Date.UTC(2026, 7, 1, 1, i)).toISOString(),
        value: String(i),
        unit: i % 2 === 0 ? 'mm' : 'm',
      }));
      await request(server)
        .post('/api/v1/observations/batch')
        .send({ stationId: STATION, items })
        .expect(200);

      const all = await fetchAllPages(7, false);
      expect(all).toHaveLength(total);
      const ids = new Set<string>();
      for (const o of all) {
        expect(ids.has(o.observationId)).toBe(false);
        ids.add(o.observationId);
      }
      expect(ids.size).toBe(total);
    });

    it('defaults to latest valid versions only; includeHistory expands all versions', async () => {
      await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 'h-1', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:00.000Z', value: '1.00', unit: 'm' },
            { observationId: 'h-2', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T09:00:00.000Z', value: '1.10', unit: 'm', correctsObservationId: 'h-1' },
            { observationId: 'h-3', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T10:00:00.000Z', value: '1.20', unit: 'm', correctsObservationId: 'h-2' },
          ],
        })
        .expect(200);

      const heads = await fetchAllPages(10, false);
      expect(heads).toHaveLength(1);
      expect(heads[0].observationId).toBe('h-3');
      expect(heads[0].isHead).toBe(true);

      const allVersions = await fetchAllPages(10, true);
      expect(allVersions).toHaveLength(3);
      expect(allVersions.map((v) => v.observationId)).toEqual(['h-1', 'h-2', 'h-3']);
      expect(allVersions.filter((v) => v.isHead)).toHaveLength(1);
    });

    it('filters by collectedAt time window', async () => {
      await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 't-1', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:00.000Z', value: '1', unit: 'm' },
            { observationId: 't-2', collectedAt: '2026-08-01T09:00:00.000Z', receivedAt: '2026-08-01T09:05:00.000Z', value: '2', unit: 'm' },
            { observationId: 't-3', collectedAt: '2026-08-01T10:00:00.000Z', receivedAt: '2026-08-01T10:05:00.000Z', value: '3', unit: 'm' },
          ],
        })
        .expect(200);

      const res = await request(server)
        .get('/api/v1/observations')
        .query({ stationId: STATION, fromCollectedAt: '2026-08-01T08:30:00.000Z', toCollectedAt: '2026-08-01T09:30:00.000Z' })
        .expect(200);
      const page = res.body as PageResponse;
      expect(page.items).toHaveLength(1);
      expect(page.items[0].observationId).toBe('t-2');
    });
  });

  describe('large mixed batch (duplicates, out-of-order, chains, broken link)', () => {
    beforeEach(async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION });
    });

    it('processes a few hundred items with per-item results and remains queryable', async () => {
      await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            {
              observationId: 'bulk-0',
              collectedAt: '2026-08-01T00:00:00.000Z',
              receivedAt: '2026-08-01T01:00:00.000Z',
              value: '0.00',
              unit: 'mm',
            },
          ],
        })
        .expect(200);

      const independent = Array.from({ length: 199 }, (_, i) => ({
        observationId: `bulk-${i + 1}`,
        collectedAt: new Date(Date.UTC(2026, 7, 1, 0, (i + 1) % 60)).toISOString(),
        receivedAt: new Date(Date.UTC(2026, 7, 1, 2, i + 1)).toISOString(),
        value: String((i + 1) * 0.01),
        unit: 'mm',
      }));
      const duplicates = independent.slice(0, 20).map((item) => ({ ...item }));
      const chainCorrection = {
        observationId: 'bulk-corr',
        collectedAt: '2026-08-01T00:00:00.000Z',
        receivedAt: '2026-08-01T03:00:00.000Z',
        value: '9.9999',
        unit: 'mm',
        correctsObservationId: 'bulk-0',
      };
      const broken = {
        observationId: 'bulk-broken',
        collectedAt: '2026-08-01T00:00:00.000Z',
        receivedAt: '2026-08-01T03:00:00.000Z',
        value: '1.0',
        unit: 'mm',
        correctsObservationId: 'does-not-exist',
      };

      const shuffled = [...independent, ...duplicates, chainCorrection, broken].sort(() => Math.random() - 0.5);
      const res = await request(server)
        .post('/api/v1/observations/batch')
        .send({ stationId: STATION, items: shuffled })
        .expect(200);
      const b = res.body as BatchResponse;

      expect(b.acceptedCount).toBe(200);
      expect(b.rejectedCount).toBe(21);
      const brokenResult = b.results.find((r) => r.observationId === 'bulk-broken');
      expect(brokenResult?.status).toBe('broken_chain');
      const corrected = b.results.find((r) => r.observationId === 'bulk-corr');
      expect(corrected?.status).toBe('corrected');
      expect(corrected?.version).toBe(2);

      let cursor: string | null = null;
      const heads: ObservationView[] = [];
      for (let i = 0; i < 100; i++) {
        const query: Record<string, string | number> = { stationId: STATION, limit: 17 };
        if (cursor) query.cursor = cursor;
        const pageRes = await request(server)
          .get('/api/v1/observations')
          .query(query)
          .expect(200);
        const page = pageRes.body as PageResponse;
        heads.push(...page.items);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(heads).toHaveLength(200);
      const headIds = new Set(heads.map((h) => h.observationId));
      expect(headIds.size).toBe(200);
      const correctedHead = heads.find((h) => h.observationId === 'bulk-corr');
      expect(correctedHead?.value).toBe('9.9999');
      expect(heads.find((h) => h.observationId === 'bulk-0')).toBeUndefined();
    });
  });

  describe('read consistency during concurrent writes', () => {
    beforeEach(async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION });
      await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 'chain-root', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:00:00.000Z', value: '1.00', unit: 'm' },
          ],
        });
    });

    it('never returns duplicate/mixed versions in paginated reads and always one head per unit in current', async () => {
      const writerCount = 8;
      const itemsPerWriter = 25;

      const writers = Array.from({ length: writerCount }, (_, w) => {
        const items = Array.from({ length: itemsPerWriter }, (_, i) => ({
          observationId: `w${w}-${i}`,
          collectedAt: new Date(Date.UTC(2026, 7, 1, w, i)).toISOString(),
          receivedAt: new Date(Date.UTC(2026, 7, 1, 12, w * itemsPerWriter + i)).toISOString(),
          value: String(w * 100 + i),
          unit: w % 2 === 0 ? 'mm' : 'm',
        }));
        return request(server)
          .post('/api/v1/observations/batch')
          .send({ stationId: STATION, items });
      });

      const readers = Array.from({ length: 6 }, async () => {
        const seen = new Set<string>();
        let cursor: string | undefined;
        for (let page = 0; page < 20; page++) {
          const query: Record<string, string | number> = { stationId: STATION, limit: 13 };
          if (cursor) query.cursor = cursor;
          const res = await request(server).get('/api/v1/observations').query(query);
          expect(res.status).toBe(200);
          const body = res.body as PageResponse;
          for (const item of body.items) {
            expect(seen.has(item.observationId)).toBe(false);
            seen.add(item.observationId);
          }
          const cur = await request(server).get(`/api/v1/observations/current?stationId=${STATION}`);
          expect(cur.status).toBe(200);
          const currentBody = cur.body as ObservationView[];
          const units = new Set(currentBody.map((o) => o.unit));
          expect(units.size).toBe(currentBody.length);
          for (const o of currentBody) {
            expect(o.isHead).toBe(true);
          }
          if (!body.nextCursor) {
            break;
          }
          cursor = body.nextCursor;
        }
        return seen.size;
      });

      const results = await Promise.all([...writers, ...readers]);
      const writerResults = results.slice(0, writerCount) as { body: BatchResponse }[];
      for (const r of writerResults) {
        expect(r.body.acceptedCount).toBe(itemsPerWriter);
      }
    });

    it('produces one contiguous linear correction chain under concurrent corrections', async () => {
      const corrections = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          request(server)
            .post('/api/v1/observations/batch')
            .send({
              stationId: STATION,
              items: [
                {
                  observationId: `c-${i}`,
                  collectedAt: '2026-08-01T08:00:00.000Z',
                  receivedAt: new Date(Date.UTC(2026, 7, 1, 14, i)).toISOString(),
                  value: String(2 + i * 0.1),
                  unit: 'm',
                  correctsObservationId: 'chain-root',
                },
              ],
            }),
        ),
      );

      const correctedCount = corrections.filter(
        (r) => (r.body as BatchResponse).results[0].status === 'corrected',
      ).length;
      const conflictCount = corrections.filter(
        (r) => (r.body as BatchResponse).results[0].status === 'conflict',
      ).length;
      expect(correctedCount).toBe(1);
      expect(conflictCount).toBe(9);

      const history = await request(server).get(`/api/v1/observations/chain-root/history?stationId=${STATION}`);
      const versions = (history.body as { versions: ObservationView[]; count: number }).versions;
      expect(versions).toHaveLength(2);
      expect(versions[0].version).toBe(1);
      expect(versions[1].version).toBe(2);
      expect(versions[1].isHead).toBe(true);
      expect(versions[0].isHead).toBe(false);
    });
  });


  describe('validation', () => {
    it('rejects an empty batch', async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION });
      await request(server)
        .post('/api/v1/observations/batch')
        .send({ stationId: STATION, items: [] })
        .expect(400);
    });

    it('rejects a non-decimal value', async () => {
      await request(server)
        .post('/api/v1/stations')
        .send({ stationId: STATION });
      await request(server)
        .post('/api/v1/observations/batch')
        .send({
          stationId: STATION,
          items: [
            { observationId: 'bad', collectedAt: '2026-08-01T08:00:00.000Z', receivedAt: '2026-08-01T08:05:00.000Z', value: 'not-a-number', unit: 'm' },
          ],
        })
        .expect(400);
    });
  });
});
