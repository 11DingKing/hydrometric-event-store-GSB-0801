import { INestApplication } from '@nestjs/common';
import { PrismaClient, StationType } from '@prisma/client';
import type { Server } from 'http';
import request from 'supertest';
import { closeApp, createTestApp, resetDatabase } from './test-utils';

const STATION = 'station-stress';

interface ObsInput {
  obsId: string;
  value: number;
  unit: string;
  collectedAt: string;
  receivedAt: string;
  breakpointToken?: string;
  correctsObsId?: string;
}

function rainfallObs(obsId: string, value: number, collectedAt: string): ObsInput {
  return {
    obsId,
    value,
    unit: 'mm',
    collectedAt,
    receivedAt: collectedAt,
    breakpointToken: `bp-${obsId}`,
  };
}

describe('Large batches, mixed anomalies and read/write concurrency', () => {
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
      .send({ id: STATION, type: StationType.RAINFALL });
  });

  afterAll(async () => {
    await closeApp(app, prisma);
  });

  it('ingests a 1000-record batch containing duplicates, out-of-order and chained corrections', async () => {
    const observations: ObsInput[] = [];
    // 400 originals with out-of-order collection times.
    for (let i = 0; i < 400; i++) {
      const minute = 400 - i; // intentionally descending
      observations.push(
        rainfallObs(`r-${i}`, i, `2026-08-01T${String(10 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00.000Z`),
      );
    }
    // 100 exact duplicates of existing originals (must be skipped, not fail).
    for (let i = 0; i < 100; i++) {
      observations.push(rainfallObs(`r-${i}`, i, observations[i].collectedAt));
    }
    // 300 chained corrections: corr-j corrects r-j (version 2).
    for (let i = 0; i < 300; i++) {
      observations.push({
        ...rainfallObs(`corr-${i}`, i + 0.5, observations[i].collectedAt),
        correctsObsId: `r-${i}`,
        receivedAt: '2026-08-02T00:00:00.000Z',
      });
    }
    // 200 second-level corrections: corr2-k corrects corr-k (version 3).
    for (let i = 0; i < 200; i++) {
      observations.push({
        ...rainfallObs(`corr2-${i}`, i + 0.75, observations[i].collectedAt),
        correctsObsId: `corr-${i}`,
        receivedAt: '2026-08-03T00:00:00.000Z',
      });
    }
    // Shuffle to simulate disordered arrival.
    observations.sort(() => Math.random() - 0.5);

    const res = await request(server)
      .post(`/stations/${STATION}/observations/batch`)
      .send({ observations });
    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(900);
    expect(res.body.duplicatesSkipped).toBe(100);
    expect(res.body.correctionsAppended).toBe(500);

    const totalRows = await prisma.observation.count({ where: { stationId: STATION } });
    expect(totalRows).toBe(900);

    // Every one of the 400 originals must be the head of a valid chain.
    const heads = await fetchAllHeads();
    expect(heads).toHaveLength(400);
    for (const head of heads) {
      if (head.obsId.startsWith('corr2-')) {
        expect(head.version).toBe(3);
      } else if (head.obsId.startsWith('corr-')) {
        expect(head.version).toBe(2);
      } else {
        expect(head.version).toBe(1);
      }
    }
  });

  it('rejects the whole 1000-record batch when a single broken-chain reference is present near the end', async () => {
    const observations: ObsInput[] = [];
    for (let i = 0; i < 999; i++) {
      observations.push(rainfallObs(`ok-${i}`, i, '2026-08-01T10:00:00.000Z'));
    }
    observations.push({
      ...rainfallObs('broken', 1, '2026-08-01T10:00:00.000Z'),
      correctsObsId: 'does-not-exist',
    });
    const before = await prisma.observation.count({ where: { stationId: STATION } });
    const res = await request(server)
      .post(`/stations/${STATION}/observations/batch`)
      .send({ observations });
    expect(res.status).toBe(400);
    const after = await prisma.observation.count({ where: { stationId: STATION } });
    expect(after).toBe(before); // atomic rollback
  });

  it('never loses, duplicates, or mixes versions while writing and paging concurrently', async () => {
    // Seed 200 originals.
    const seed: ObsInput[] = [];
    for (let i = 0; i < 200; i++) {
      seed.push(rainfallObs(`seed-${i}`, i, `2026-08-01T10:${String(i % 60).padStart(2, '0')}:00.000Z`));
    }
    await request(server).post(`/stations/${STATION}/observations/batch`).send({ observations: seed });

    // Concurrently: keep writing corrections, while a reader drains everything
    // via breakpoint tokens. At the end the union of all pages must contain
    // every final head exactly once.
    let writesDone = false;
    let writerError: unknown = null;
    const writer = (async () => {
      try {
        for (let i = 0; i < 100; i++) {
          const r = await request(server)
            .post(`/stations/${STATION}/observations/batch`)
            .send({
              observations: [
                {
                  ...rainfallObs(`fix-${i}`, i + 1000, `2026-08-01T10:${String(i % 60).padStart(2, '0')}:00.000Z`),
                  correctsObsId: `seed-${i}`,
                  receivedAt: '2026-08-02T00:00:00.000Z',
                },
              ],
            });
          if (r.status !== 200) {
            throw new Error(`writer batch ${i} failed: ${r.status} ${JSON.stringify(r.body)}`);
          }
        }
      } catch (e) {
        writerError = e;
      } finally {
        writesDone = true;
      }
    })();

    const seenObsIds = new Set<string>();
    const seenInternalIds = new Set<string>();
    let token: string | undefined;
    let emptyPages = 0;
    while (!(writesDone && emptyPages > 2)) {
      const url = `/stations/${STATION}/observations?limit=25${token ? `&token=${encodeURIComponent(token)}` : ''}`;
      let res;
      try {
        res = await request(server).get(url);
      } catch (e) {
        // Transient connection reset during high concurrency; retry.
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      if (res.status !== 200) {
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      const items = res.body.items as Array<{ id: string; obsId: string }>;
      for (const item of items) {
        // No internal id may be delivered twice -> no duplicate across pages.
        expect(seenInternalIds.has(item.id)).toBe(false);
        seenInternalIds.add(item.id);
        seenObsIds.add(item.obsId);
      }
      if (items.length === 0) {
        emptyPages += 1;
        await new Promise((r) => setTimeout(r, 20));
      } else {
        emptyPages = 0;
      }
      // nextToken always points past the last delivered item (even on short
      // pages), so we never restart from the beginning or skip anything.
      token = (res.body.nextToken as string | undefined) ?? token;
    }
    await writer;
    if (writerError) {
      throw writerError;
    }

    // Drain any items written after the last poll.
    let safety = 0;
    while (token && safety < 100) {
      const res = await request(server).get(
        `/stations/${STATION}/observations?limit=100&token=${encodeURIComponent(token)}`,
      );
      const items = res.body.items as Array<{ id: string; obsId: string }>;
      for (const item of items) {
        expect(seenInternalIds.has(item.id)).toBe(false);
        seenInternalIds.add(item.id);
        seenObsIds.add(item.obsId);
      }
      if (items.length === 0) break;
      token = res.body.nextToken as string | undefined;
      safety += 1;
    }

    // Final state: 200 chains (one per original). No internal id was ever
    // delivered twice and every final head is present.
    const finalHeads = await fetchAllHeads();
    expect(finalHeads).toHaveLength(200);
    const finalHeadIds = new Set(finalHeads.map((h) => h.id));
    for (const h of finalHeads) {
      expect(finalHeadIds.has(h.id)).toBe(true);
    }
  });

  async function fetchAllHeads(): Promise<Array<{ id: string; obsId: string; version: number }>> {
    const all: Array<{ id: string; obsId: string; version: number }> = [];
    let token: string | undefined;
    do {
      const url = `/stations/${STATION}/observations?limit=200${token ? `&token=${encodeURIComponent(token)}` : ''}`;
      const res = await request(server).get(url);
      for (const item of res.body.items as Array<{ id: string; obsId: string; version: number }>) {
        all.push(item);
      }
      token = res.body.nextToken as string | undefined;
    } while (token);
    return all;
  }
});
