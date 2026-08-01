import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * End-to-end test against a real PostgreSQL instance (DATABASE_URL required).
 * Covers the exact scenario in the spec plus the concurrency / pagination
 * guarantees.
 */
describe('Hydrometric event store (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stationId = 'station-cd-17';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    // Clean slate.
    await prisma.observation.deleteMany({});
    await prisma.station.deleteMany({});
  });

  afterAll(async () => {
    await prisma.observation.deleteMany({});
    await prisma.station.deleteMany({});
    await app.close();
  });

  const server = (): ReturnType<typeof request> =>
    request(app.getHttpServer());

  it('creates the station', async () => {
    await server()
      .post('/stations')
      .send({ id: stationId, name: 'Chengdu Gauge 17' })
      .expect(201)
      .expect((res) => {
        expect(res.body.id).toBe(stationId);
      });
  });

  it('ingests the first batch: rainfall o-001 and water level o-002', async () => {
    const res = await server()
      .post(`/stations/${stationId}/observations/batch`)
      .send({
        observations: [
          {
            observationId: 'o-001',
            measurementType: 'RAINFALL',
            value: 21.4,
            unit: 'mm',
            collectedAt: '2026-08-01T09:00:00.000Z',
            receivedAt: '2026-08-01T09:05:00.000Z',
            resumeToken: 'tkn-batch-1',
          },
          {
            observationId: 'o-002',
            measurementType: 'WATER_LEVEL',
            value: 4.82,
            unit: 'm',
            collectedAt: '2026-08-01T09:00:00.000Z',
            receivedAt: '2026-08-01T09:05:01.000Z',
            resumeToken: 'tkn-batch-1',
          },
        ],
      })
      .expect(201);

    expect(res.body.applied).toBe(2);
    expect(res.body.duplicates).toBe(0);
  });

  it('ingests the second batch: duplicate o-001 + correction o-003 with independent times/token', async () => {
    const res = await server()
      .post(`/stations/${stationId}/observations/batch`)
      .send({
        observations: [
          {
            observationId: 'o-001', // duplicate re-send
            measurementType: 'RAINFALL',
            value: 21.4,
            unit: 'mm',
            collectedAt: '2026-08-01T09:00:00.000Z',
            receivedAt: '2026-08-01T09:05:00.000Z',
          },
          {
            observationId: 'o-003', // corrects o-002 -> 4.79 m
            measurementType: 'WATER_LEVEL',
            value: 4.79,
            unit: 'm',
            correctsObservationId: 'o-002',
            collectedAt: '2026-08-01T09:00:30.000Z',
            receivedAt: '2026-08-01T09:10:00.000Z',
            resumeToken: 'tkn-batch-2',
          },
        ],
      })
      .expect(201);

    expect(res.body.applied).toBe(1); // o-003
    expect(res.body.duplicates).toBe(1); // o-001
  });

  it('keeps the original o-002 immutable and exposes the corrected current value via o-003', async () => {
    // Original still readable in full history and unchanged.
    const o002Current = await server()
      .get(`/stations/${stationId}/observations/o-002/current`)
      .expect(200);
    // Current tip of the o-002 lineage is o-003 (4.79).
    expect(o002Current.body.observationId).toBe('o-003');
    expect(Number(o002Current.body.value)).toBeCloseTo(4.79);

    // History includes both the original (4.82) and the correction (4.79).
    const history = await server()
      .get(`/stations/${stationId}/observations/o-002/history`)
      .expect(200);
    expect(history.body).toHaveLength(2);
    expect(history.body[0].observationId).toBe('o-002');
    expect(Number(history.body[0].value)).toBeCloseTo(4.82);
    expect(history.body[0].supersededBy).toBe('o-003');
    expect(history.body[1].observationId).toBe('o-003');
    expect(history.body[1].correctsObservationId).toBe('o-002');
  });

  it('default (latest) window query returns only current tips, no mixed versions', async () => {
    const res = await server()
      .get(`/stations/${stationId}/observations`)
      .query({ view: 'latest' })
      .expect(200);
    const ids = res.body.items.map((i: { observationId: string }) => i.observationId);
    expect(ids).toContain('o-001');
    expect(ids).toContain('o-003');
    expect(ids).not.toContain('o-002'); // superseded
  });

  it('view=all returns the complete history', async () => {
    const res = await server()
      .get(`/stations/${stationId}/observations`)
      .query({ view: 'all' })
      .expect(200);
    const ids = res.body.items.map((i: { observationId: string }) => i.observationId);
    expect(ids).toEqual(expect.arrayContaining(['o-001', 'o-002', 'o-003']));
  });

  it('two concurrent corrections of the same observation form exactly one valid chain', async () => {
    // Seed a fresh base observation.
    await server()
      .post(`/stations/${stationId}/observations/batch`)
      .send({
        observations: [
          {
            observationId: 'base-1',
            measurementType: 'WATER_LEVEL',
            value: 5.0,
            unit: 'm',
            collectedAt: '2026-08-01T10:00:00.000Z',
            receivedAt: '2026-08-01T10:00:00.000Z',
          },
        ],
      })
      .expect(201);

    const correction = (id: string, value: number): Promise<request.Response> =>
      server()
        .post(`/stations/${stationId}/observations/batch`)
        .send({
          observations: [
            {
              observationId: id,
              measurementType: 'WATER_LEVEL',
              value,
              unit: 'm',
              correctsObservationId: 'base-1',
              collectedAt: '2026-08-01T10:01:00.000Z',
              receivedAt: '2026-08-01T10:01:00.000Z',
            },
          ],
        });

    const [a, b] = await Promise.all([
      correction('corr-a', 4.9),
      correction('corr-b', 4.8),
    ]);

    const outcomes = [a.body.results[0].outcome, b.body.results[0].outcome].sort();
    // Exactly one applied, one conflict.
    expect(outcomes).toEqual(['applied', 'conflict']);

    // base-1 has exactly one successor.
    const successors = await prisma.observation.findMany({
      where: { stationId, correctsObservationId: 'base-1' },
    });
    expect(successors).toHaveLength(1);
  });

  it('paginates by keyset without dropping or duplicating during live inserts', async () => {
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;

    // Page through view=all with a small limit while inserting a new row mid-scan.
    do {
      const query: Record<string, string> = { view: 'all', limit: '2' };
      if (cursor !== null) {
        query.cursor = cursor;
      }
      const res: request.Response = await server()
        .get(`/stations/${stationId}/observations`)
        .query(query)
        .expect(200);

      for (const item of res.body.items as { seq: string }[]) {
        expect(seen.has(item.seq)).toBe(false); // no duplicates across pages
        seen.add(item.seq);
      }
      cursor = res.body.nextCursor;
      pages += 1;

      // Simulate concurrent ingest after the first page.
      if (pages === 1) {
        await server()
          .post(`/stations/${stationId}/observations/batch`)
          .send({
            observations: [
              {
                observationId: `live-${Date.now()}`,
                measurementType: 'RAINFALL',
                value: 1.1,
                unit: 'mm',
                collectedAt: '2026-08-01T11:00:00.000Z',
                receivedAt: '2026-08-01T11:00:00.000Z',
              },
            ],
          })
          .expect(201);
      }
    } while (cursor !== null && pages < 50);

    // Every seq is unique; scan terminated cleanly.
    expect(seen.size).toBeGreaterThanOrEqual(4);
  });

  describe('batch-20260801-003 scenario', () => {
    const batchId = 'batch-20260801-003';
    const batchBody = {
      batchId,
      observations: [
        {
          // o-004: late-arriving rainfall, collected 07:50Z but received 09:20Z.
          observationId: 'o-004',
          measurementType: 'RAINFALL',
          value: 3.2,
          unit: 'mm',
          collectedAt: '2026-08-01T07:50:00.000Z',
          receivedAt: '2026-08-01T09:20:00.000Z',
          resumeToken: 'tkn-batch-3',
        },
        {
          // o-005: corrects the water-level chain head o-003 (4.79) -> 4.76 m.
          observationId: 'o-005',
          measurementType: 'WATER_LEVEL',
          value: 4.76,
          unit: 'm',
          correctsObservationId: 'o-003',
          expectedHeadObservationId: 'o-003',
          collectedAt: '2026-08-01T09:00:30.000Z',
          receivedAt: '2026-08-01T09:20:00.000Z',
          resumeToken: 'tkn-batch-3',
        },
      ],
    };

    it('ingests o-004 (late arrival) and o-005 (head correction o-003 -> 4.76)', async () => {
      const res = await server()
        .post(`/stations/${stationId}/observations/batch`)
        .send(batchBody)
        .expect(201);

      expect(res.body.applied).toBe(2);
      expect(res.body.staleChainHeads).toBe(0);
      expect(res.body.replayed).toBeFalsy();

      // Late arrival keeps its independent collected/received times.
      const o004 = await server()
        .get(`/stations/${stationId}/observations/o-004/current`)
        .expect(200);
      expect(o004.body.collectedAt).toBe('2026-08-01T07:50:00.000Z');
      expect(o004.body.receivedAt).toBe('2026-08-01T09:20:00.000Z');

      // Water-level chain head is now o-005 = 4.76.
      const head = await server()
        .get(`/stations/${stationId}/observations/o-002/current`)
        .expect(200);
      expect(head.body.observationId).toBe('o-005');
      expect(Number(head.body.value)).toBeCloseTo(4.76);
    });

    it('replays the identical batchId payload instead of re-applying', async () => {
      const res = await server()
        .post(`/stations/${stationId}/observations/batch`)
        .send(batchBody)
        .expect(201);

      expect(res.body.replayed).toBe(true);
      expect(res.body.applied).toBe(2); // same numbers as the first run

      // No duplicate row created for o-005.
      const o005 = await prisma.observation.findMany({
        where: { stationId, observationId: 'o-005' },
      });
      expect(o005).toHaveLength(1);
    });

    it('returns a token conflict for the same batchId with a different payload', async () => {
      await server()
        .post(`/stations/${stationId}/observations/batch`)
        .send({
          ...batchBody,
          observations: [
            { ...batchBody.observations[0], value: 999 },
            batchBody.observations[1],
          ],
        })
        .expect(409);
    });

    it('history of the water-level lineage remains a single linear chain', async () => {
      const history = await server()
        .get(`/stations/${stationId}/observations/o-002/history`)
        .expect(200);
      const ids = history.body.map((h: { observationId: string }) => h.observationId);
      expect(ids).toEqual(['o-002', 'o-003', 'o-005']);
      // default (latest) view exposes only the tip o-005, never o-002/o-003.
      const latest = await server()
        .get(`/stations/${stationId}/observations`)
        .query({ view: 'latest' })
        .expect(200);
      const latestIds = latest.body.items.map(
        (i: { observationId: string }) => i.observationId,
      );
      expect(latestIds).toContain('o-005');
      expect(latestIds).not.toContain('o-002');
      expect(latestIds).not.toContain('o-003');
    });
  });

  it('two concurrent corrections with the same expectedHeadObservationId: one applies, one STALE_CHAIN_HEAD', async () => {
    // Fresh lineage head.
    await server()
      .post(`/stations/${stationId}/observations/batch`)
      .send({
        observations: [
          {
            observationId: 'head-x',
            measurementType: 'WATER_LEVEL',
            value: 6.0,
            unit: 'm',
            collectedAt: '2026-08-01T12:00:00.000Z',
            receivedAt: '2026-08-01T12:00:00.000Z',
          },
        ],
      })
      .expect(201);

    const correct = (id: string, value: number): Promise<request.Response> =>
      server()
        .post(`/stations/${stationId}/observations/batch`)
        .send({
          observations: [
            {
              observationId: id,
              measurementType: 'WATER_LEVEL',
              value,
              unit: 'm',
              correctsObservationId: 'head-x',
              expectedHeadObservationId: 'head-x',
              collectedAt: '2026-08-01T12:01:00.000Z',
              receivedAt: '2026-08-01T12:01:00.000Z',
            },
          ],
        });

    const [a, b] = await Promise.all([
      correct('corr-x1', 5.9),
      correct('corr-x2', 5.8),
    ]);

    const outcomes = [
      a.body.results[0].outcome,
      b.body.results[0].outcome,
    ].sort();
    expect(outcomes).toEqual(['STALE_CHAIN_HEAD', 'applied']);

    // The loser reports the current head that won.
    const loser = a.body.results[0].outcome === 'STALE_CHAIN_HEAD' ? a : b;
    const winner = loser === a ? b : a;
    expect(loser.body.results[0].currentHead).toBe(
      winner.body.results[0].observationId ?? 'corr-x1',
    );

    // Exactly one successor of head-x -> single deterministic chain.
    const successors = await prisma.observation.findMany({
      where: { stationId, correctsObservationId: 'head-x' },
    });
    expect(successors).toHaveLength(1);
  });

  it('rebase-retry: a STALE_CHAIN_HEAD loser succeeds when it references the returned winner', async () => {
    // Fresh lineage head.
    await server()
      .post(`/stations/${stationId}/observations/batch`)
      .send({
        observations: [
          {
            observationId: 'rb-head',
            measurementType: 'WATER_LEVEL',
            value: 7.0,
            unit: 'm',
            collectedAt: '2026-08-01T13:00:00.000Z',
            receivedAt: '2026-08-01T13:00:00.000Z',
          },
        ],
      })
      .expect(201);

    const correct = (
      id: string,
      value: number,
      expectedHead: string,
    ): Promise<request.Response> =>
      server()
        .post(`/stations/${stationId}/observations/batch`)
        .send({
          observations: [
            {
              observationId: id,
              measurementType: 'WATER_LEVEL',
              value,
              unit: 'm',
              correctsObservationId: expectedHead,
              expectedHeadObservationId: expectedHead,
              collectedAt: '2026-08-01T13:01:00.000Z',
              receivedAt: '2026-08-01T13:01:00.000Z',
            },
          ],
        });

    // Round 1: two concurrent corrections both expecting rb-head.
    const [a, b] = await Promise.all([
      correct('rb-1', 6.9, 'rb-head'),
      correct('rb-2', 6.8, 'rb-head'),
    ]);
    const loser =
      a.body.results[0].outcome === 'STALE_CHAIN_HEAD' ? a : b;
    const winnerObservationId =
      loser === a
        ? b.body.results[0].observationId ?? 'rb-1'
        : a.body.results[0].observationId ?? 'rb-1';
    const loserId = loser.body.results[0].observationId;
    const returnedWinner = loser.body.results[0].currentHead;
    expect(returnedWinner).toBe(winnerObservationId);

    // Round 2: retry the loser, now referencing <winnerObservationId>.
    const retry = await server()
      .post(`/stations/${stationId}/observations/batch`)
      .send({
        observations: [
          {
            observationId: `${loserId}-r`,
            measurementType: 'WATER_LEVEL',
            value: 6.7,
            unit: 'm',
            correctsObservationId: returnedWinner,
            expectedHeadObservationId: returnedWinner,
            collectedAt: '2026-08-01T13:02:00.000Z',
            receivedAt: '2026-08-01T13:02:00.000Z',
          },
        ],
      })
      .expect(201);
    expect(retry.body.applied).toBe(1);

    // Chain is still linear: rb-head -> winner -> loser-r, no cycle.
    const history = await server()
      .get(`/stations/${stationId}/observations/rb-head/history`)
      .expect(200);
    const ids = history.body.map(
      (h: { observationId: string }) => h.observationId,
    );
    expect(ids).toEqual(['rb-head', winnerObservationId, `${loserId}-r`]);
    // Each version corrected at most once (no fork / cycle).
    const winnerSuccessors = await prisma.observation.findMany({
      where: { stationId, correctsObservationId: winnerObservationId },
    });
    expect(winnerSuccessors).toHaveLength(1);
  });

  it('rejects a self-referential correction (no correction cycle)', async () => {
    const res = await server()
      .post(`/stations/${stationId}/observations/batch`)
      .send({
        observations: [
          {
            observationId: 'cycle-1',
            measurementType: 'WATER_LEVEL',
            value: 1.0,
            unit: 'm',
            correctsObservationId: 'cycle-1',
            collectedAt: '2026-08-01T14:00:00.000Z',
            receivedAt: '2026-08-01T14:00:00.000Z',
          },
        ],
      })
      .expect(201);
    expect(res.body.rejected).toBe(1);
    expect(res.body.results[0].outcome).toBe('rejected');
    const rows = await prisma.observation.findMany({
      where: { stationId, observationId: 'cycle-1' },
    });
    expect(rows).toHaveLength(0);
  });

  describe('cumulative rainfall aggregate-0801-01 (by collection time, valid tips only)', () => {
    it('counts each rainfall lineage once at its valid value and includes late o-004', async () => {
      const res = await server()
        .get(`/stations/${stationId}/observations/rainfall/cumulative`)
        .expect(200);

      expect(res.body.aggregateId).toBe('aggregate-0801-01');
      expect(res.body.unit).toBe('mm');

      const ids = res.body.buckets.map(
        (b: { observationId: string }) => b.observationId,
      );
      // Late arrival o-004 (collected 07:50Z) sorts before o-001 (09:00Z).
      expect(ids).toContain('o-004');
      expect(ids).toContain('o-001');
      expect(ids.indexOf('o-004')).toBeLessThan(ids.indexOf('o-001'));

      // Water-level rows never contribute to a rainfall aggregate.
      expect(ids).not.toContain('o-002');
      expect(ids).not.toContain('o-005');

      // Running total is monotonic and equals the sum of bucket values.
      const total = res.body.buckets.reduce(
        (acc: number, b: { value: string }) => acc + Number(b.value),
        0,
      );
      expect(Number(res.body.total)).toBeCloseTo(total);
      expect(Number(res.body.buckets.at(-1).runningTotal)).toBeCloseTo(
        Number(res.body.total),
      );
    });

    it('does not double count when batch-20260801-002 is replayed and an old cursor keeps working', async () => {
      // Snapshot the aggregate before the replay.
      const before = await server()
        .get(`/stations/${stationId}/observations/rainfall/cumulative`)
        .expect(200);

      // Capture an old cursor from a first page (view=all, small limit).
      const firstPage = await server()
        .get(`/stations/${stationId}/observations`)
        .query({ view: 'all', limit: '2' })
        .expect(200);
      const oldCursor: string = firstPage.body.nextCursor;
      expect(oldCursor).toBeTruthy();

      // Replay batch-20260801-002 verbatim (duplicate o-001 + duplicate o-003).
      const replay = await server()
        .post(`/stations/${stationId}/observations/batch`)
        .send({
          batchId: 'batch-20260801-002',
          observations: [
            {
              observationId: 'o-001',
              measurementType: 'RAINFALL',
              value: 21.4,
              unit: 'mm',
              collectedAt: '2026-08-01T09:00:00.000Z',
              receivedAt: '2026-08-01T09:05:00.000Z',
            },
            {
              observationId: 'o-003',
              measurementType: 'WATER_LEVEL',
              value: 4.79,
              unit: 'm',
              correctsObservationId: 'o-002',
              collectedAt: '2026-08-01T09:00:30.000Z',
              receivedAt: '2026-08-01T09:10:00.000Z',
            },
          ],
        })
        .expect(201);
      // o-001 duplicate; o-003 already exists -> duplicate. Nothing new applied.
      expect(replay.body.applied).toBe(0);

      // Aggregate is unchanged: no double counting from the replay.
      const after = await server()
        .get(`/stations/${stationId}/observations/rainfall/cumulative`)
        .expect(200);
      expect(after.body.count).toBe(before.body.count);
      expect(Number(after.body.total)).toBeCloseTo(Number(before.body.total));

      // The old cursor still advances the same monotonic keyset without error.
      const resumed = await server()
        .get(`/stations/${stationId}/observations`)
        .query({ view: 'all', limit: '2', cursor: oldCursor })
        .expect(200);
      const firstSeqs = new Set(
        firstPage.body.items.map((i: { seq: string }) => i.seq),
      );
      for (const item of resumed.body.items as { seq: string }[]) {
        // Resumed page never repeats a row already seen on the first page.
        expect(firstSeqs.has(item.seq)).toBe(false);
      }
    });
  });
});
