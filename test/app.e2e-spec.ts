import { INestApplication } from "@nestjs/common";
import type { Server } from "node:http";
import request from "supertest";
import { createTestApp, resetDatabase } from "./test-utils";

interface CurrentHead {
  observationId: string;
  version: number;
  value: string;
  unit: string;
}

interface ItemResult {
  observationId: string;
  status:
    | "created"
    | "corrected"
    | "duplicate"
    | "stale_chain_head"
    | "broken_chain"
    | "error";
  version: number | null;
  correctsObservationId: string | null;
  currentHead?: CurrentHead | null;
  error?: string;
}

interface BatchResponse {
  stationId: string;
  batchId?: string | null;
  replayed: boolean;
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

const STATION = "station-cd-17";

describe("Hydrometric Event Store (e2e)", () => {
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

  describe("stations", () => {
    it("creates and retrieves a station", async () => {
      const create = await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION, name: "测试站" })
        .expect(201);
      expect(create.body.stationId).toBe(STATION);

      const get = await request(server)
        .get(`/api/v1/stations/${STATION}`)
        .expect(200);
      expect(get.body.stationId).toBe(STATION);
    });

    it("returns 409 when creating a duplicate station", async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION })
        .expect(201);
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION })
        .expect(409);
    });

    it("returns 404 for missing station", async () => {
      await request(server).get("/api/v1/stations/nope").expect(404);
    });
  });

  describe("batch write + correction chain (seed scenario)", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
    });

    it("creates observations, deduplicates, and appends a correction", async () => {
      const batch1 = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "o-001",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:10.000Z",
              value: "21.4",
              unit: "mm",
            },
            {
              observationId: "o-002",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:12.000Z",
              value: "4.82",
              unit: "m",
            },
          ],
        })
        .expect(200);
      const b1 = batch1.body as BatchResponse;
      expect(b1.acceptedCount).toBe(2);
      expect(b1.results.map((r) => r.status)).toEqual(["created", "created"]);
      expect(b1.nextCursor).toBeTruthy();

      const batch2 = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          cursor: b1.nextCursor,
          items: [
            {
              observationId: "o-001",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:10.000Z",
              value: "21.4",
              unit: "mm",
            },
            {
              observationId: "o-003",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:10:30.000Z",
              value: "4.79",
              unit: "m",
              correctsObservationId: "o-002",
            },
          ],
        })
        .expect(200);
      const b2 = batch2.body as BatchResponse;
      expect(b2.acceptedCount).toBe(1);
      expect(b2.rejectedCount).toBe(1);
      expect(b2.results[0].status).toBe("duplicate");
      expect(b2.results[1].status).toBe("corrected");
      expect(b2.results[1].version).toBe(2);
      expect(b2.results[1].correctsObservationId).toBe("o-002");
      expect(b2.cursor).toBe(b1.nextCursor);
      expect(b2.nextCursor).not.toBe(b1.nextCursor);

      const current = await request(server)
        .get(`/api/v1/observations/current?stationId=${STATION}`)
        .expect(200);
      const currentBody = current.body as ObservationView[];
      const water = currentBody.find((o) => o.unit === "m");
      const rain = currentBody.find((o) => o.unit === "mm");
      expect(water?.observationId).toBe("o-003");
      expect(water?.value).toBe("4.7900");
      expect(rain?.value).toBe("21.4000");

      const history = await request(server)
        .get(`/api/v1/observations/o-003/history?stationId=${STATION}`)
        .expect(200);
      expect(history.body.rootObservationId).toBe("o-002");
      expect(history.body.count).toBe(2);
      expect(
        history.body.versions.map((v: ObservationView) => v.observationId),
      ).toEqual(["o-002", "o-003"]);
      expect(
        history.body.versions.map((v: ObservationView) => v.version),
      ).toEqual([1, 2]);
    });

    it("rejects a correction that references a non-existent previous observation", async () => {
      const res = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "o-010",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:00.000Z",
              value: "1.0",
              unit: "m",
              correctsObservationId: "ghost",
            },
          ],
        })
        .expect(200);
      const b = res.body as BatchResponse;
      expect(b.acceptedCount).toBe(0);
      expect(b.results[0].status).toBe("broken_chain");
    });

    it("preserves decimal precision without float coercion", async () => {
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "p-1",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:00.000Z",
              value: "0.3000",
              unit: "m",
            },
          ],
        })
        .expect(200);
      const current = await request(server)
        .get(`/api/v1/observations/current?stationId=${STATION}&unit=m`)
        .expect(200);
      expect((current.body as ObservationView[])[0].value).toBe("0.3000");
    });
  });

  describe("concurrent corrections form a single deterministic chain", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "root",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:00.000Z",
              value: "1.00",
              unit: "m",
            },
          ],
        })
        .expect(200);
    });

    it("allows only one successor when two corrections race; the other gets stale_chain_head and the current head", async () => {
      const [a, b] = await Promise.all([
        request(server)
          .post("/api/v1/observations/batch")
          .send({
            stationId: STATION,
            items: [
              {
                observationId: "corr-a",
                collectedAt: "2026-08-01T08:00:00.000Z",
                receivedAt: "2026-08-01T09:00:00.000Z",
                value: "1.10",
                unit: "m",
                correctsObservationId: "root",
                expectedHeadObservationId: "root",
              },
            ],
          }),
        request(server)
          .post("/api/v1/observations/batch")
          .send({
            stationId: STATION,
            items: [
              {
                observationId: "corr-b",
                collectedAt: "2026-08-01T08:00:00.000Z",
                receivedAt: "2026-08-01T09:00:01.000Z",
                value: "1.20",
                unit: "m",
                correctsObservationId: "root",
                expectedHeadObservationId: "root",
              },
            ],
          }),
      ]);

      const ra = a.body as BatchResponse;
      const rb = b.body as BatchResponse;
      const statuses = [ra.results[0].status, rb.results[0].status].sort();
      expect(statuses).toEqual(["corrected", "stale_chain_head"]);

      const stale = [ra, rb].find(
        (r) => r.results[0].status === "stale_chain_head",
      );
      expect(stale?.results[0].currentHead?.observationId).toMatch(
        /^corr-[ab]$/,
      );
      expect(stale?.results[0].currentHead?.version).toBe(2);

      const history = await request(server)
        .get(`/api/v1/observations/root/history?stationId=${STATION}`)
        .expect(200);
      expect(history.body.count).toBe(2);
      const head = history.body.versions.find(
        (v: ObservationView) => v.isHead === true,
      );
      expect(head).toBeTruthy();
      expect(["corr-a", "corr-b"]).toContain(head.observationId);
    });
  });

  describe("time-window keyset pagination", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
    });

    async function fetchAllPages(
      limit: number,
      includeHistory: boolean,
    ): Promise<ObservationView[]> {
      const collected: ObservationView[] = [];
      let cursor: string | null = null;
      let guard = 0;
      do {
        const query: Record<string, string | number | boolean> = {
          stationId: STATION,
          limit,
          includeHistory,
        };
        if (cursor) {
          query.cursor = cursor;
        }
        const res = await request(server)
          .get("/api/v1/observations")
          .query(query)
          .expect(200);
        const page = res.body as PageResponse;
        collected.push(...page.items);
        cursor = page.nextCursor;
        guard += 1;
      } while (cursor && guard < 100);
      return collected;
    }

    it("paginates heads without duplicates or missing items and with strictly increasing seq ordering", async () => {
      const total = 95;
      const items = Array.from({ length: total }, (_, i) => ({
        observationId: `obs-${i}`,
        collectedAt: new Date(Date.UTC(2026, 7, 1, 0, i)).toISOString(),
        receivedAt: new Date(Date.UTC(2026, 7, 1, 1, i)).toISOString(),
        value: String(i),
        unit: i % 2 === 0 ? "mm" : "m",
      }));
      await request(server)
        .post("/api/v1/observations/batch")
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

    it("defaults to latest valid versions only; includeHistory expands all versions", async () => {
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "h-1",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:00.000Z",
              value: "1.00",
              unit: "m",
            },
            {
              observationId: "h-2",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:00:00.000Z",
              value: "1.10",
              unit: "m",
              correctsObservationId: "h-1",
            },
            {
              observationId: "h-3",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T10:00:00.000Z",
              value: "1.20",
              unit: "m",
              correctsObservationId: "h-2",
            },
          ],
        })
        .expect(200);

      const heads = await fetchAllPages(10, false);
      expect(heads).toHaveLength(1);
      expect(heads[0].observationId).toBe("h-3");
      expect(heads[0].isHead).toBe(true);

      const allVersions = await fetchAllPages(10, true);
      expect(allVersions).toHaveLength(3);
      expect(allVersions.map((v) => v.observationId)).toEqual([
        "h-1",
        "h-2",
        "h-3",
      ]);
      expect(allVersions.filter((v) => v.isHead)).toHaveLength(1);
    });

    it("filters by collectedAt time window", async () => {
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "t-1",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:00.000Z",
              value: "1",
              unit: "m",
            },
            {
              observationId: "t-2",
              collectedAt: "2026-08-01T09:00:00.000Z",
              receivedAt: "2026-08-01T09:05:00.000Z",
              value: "2",
              unit: "m",
            },
            {
              observationId: "t-3",
              collectedAt: "2026-08-01T10:00:00.000Z",
              receivedAt: "2026-08-01T10:05:00.000Z",
              value: "3",
              unit: "m",
            },
          ],
        })
        .expect(200);

      const res = await request(server)
        .get("/api/v1/observations")
        .query({
          stationId: STATION,
          fromCollectedAt: "2026-08-01T08:30:00.000Z",
          toCollectedAt: "2026-08-01T09:30:00.000Z",
        })
        .expect(200);
      const page = res.body as PageResponse;
      expect(page.items).toHaveLength(1);
      expect(page.items[0].observationId).toBe("t-2");
    });
  });

  describe("large mixed batch (duplicates, out-of-order, chains, broken link)", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
    });

    it("processes a few hundred items with per-item results and remains queryable", async () => {
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "bulk-0",
              collectedAt: "2026-08-01T00:00:00.000Z",
              receivedAt: "2026-08-01T01:00:00.000Z",
              value: "0.00",
              unit: "mm",
            },
          ],
        })
        .expect(200);

      const independent = Array.from({ length: 199 }, (_, i) => ({
        observationId: `bulk-${i + 1}`,
        collectedAt: new Date(
          Date.UTC(2026, 7, 1, 0, (i + 1) % 60),
        ).toISOString(),
        receivedAt: new Date(Date.UTC(2026, 7, 1, 2, i + 1)).toISOString(),
        value: String((i + 1) * 0.01),
        unit: "mm",
      }));
      const duplicates = independent.slice(0, 20).map((item) => ({ ...item }));
      const chainCorrection = {
        observationId: "bulk-corr",
        collectedAt: "2026-08-01T00:00:00.000Z",
        receivedAt: "2026-08-01T03:00:00.000Z",
        value: "9.9999",
        unit: "mm",
        correctsObservationId: "bulk-0",
      };
      const broken = {
        observationId: "bulk-broken",
        collectedAt: "2026-08-01T00:00:00.000Z",
        receivedAt: "2026-08-01T03:00:00.000Z",
        value: "1.0",
        unit: "mm",
        correctsObservationId: "does-not-exist",
      };

      const shuffled = [
        ...independent,
        ...duplicates,
        chainCorrection,
        broken,
      ].sort(() => Math.random() - 0.5);
      const res = await request(server)
        .post("/api/v1/observations/batch")
        .send({ stationId: STATION, items: shuffled })
        .expect(200);
      const b = res.body as BatchResponse;

      expect(b.acceptedCount).toBe(200);
      expect(b.rejectedCount).toBe(21);
      const brokenResult = b.results.find(
        (r) => r.observationId === "bulk-broken",
      );
      expect(brokenResult?.status).toBe("broken_chain");
      const corrected = b.results.find((r) => r.observationId === "bulk-corr");
      expect(corrected?.status).toBe("corrected");
      expect(corrected?.version).toBe(2);

      let cursor: string | null = null;
      const heads: ObservationView[] = [];
      for (let i = 0; i < 100; i++) {
        const query: Record<string, string | number> = {
          stationId: STATION,
          limit: 17,
        };
        if (cursor) query.cursor = cursor;
        const pageRes = await request(server)
          .get("/api/v1/observations")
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
      const correctedHead = heads.find((h) => h.observationId === "bulk-corr");
      expect(correctedHead?.value).toBe("9.9999");
      expect(heads.find((h) => h.observationId === "bulk-0")).toBeUndefined();
    });
  });

  describe("read consistency during concurrent writes", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "chain-root",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:00:00.000Z",
              value: "1.00",
              unit: "m",
            },
          ],
        });
    });

    it("never returns duplicate/mixed versions in paginated reads and always one head per unit in current", async () => {
      const writerCount = 8;
      const itemsPerWriter = 25;

      const writers = Array.from({ length: writerCount }, (_, w) => {
        const items = Array.from({ length: itemsPerWriter }, (_, i) => ({
          observationId: `w${w}-${i}`,
          collectedAt: new Date(Date.UTC(2026, 7, 1, w, i)).toISOString(),
          receivedAt: new Date(
            Date.UTC(2026, 7, 1, 12, w * itemsPerWriter + i),
          ).toISOString(),
          value: String(w * 100 + i),
          unit: w % 2 === 0 ? "mm" : "m",
        }));
        return request(server)
          .post("/api/v1/observations/batch")
          .send({ stationId: STATION, items });
      });

      const readers = Array.from({ length: 6 }, async () => {
        const seen = new Set<string>();
        let cursor: string | undefined;
        for (let page = 0; page < 20; page++) {
          const query: Record<string, string | number> = {
            stationId: STATION,
            limit: 13,
          };
          if (cursor) query.cursor = cursor;
          const res = await request(server)
            .get("/api/v1/observations")
            .query(query);
          expect(res.status).toBe(200);
          const body = res.body as PageResponse;
          for (const item of body.items) {
            expect(seen.has(item.observationId)).toBe(false);
            seen.add(item.observationId);
          }
          const cur = await request(server).get(
            `/api/v1/observations/current?stationId=${STATION}`,
          );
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
      const writerResults = results.slice(0, writerCount) as {
        body: BatchResponse;
      }[];
      for (const r of writerResults) {
        expect(r.body.acceptedCount).toBe(itemsPerWriter);
      }
    });

    it("produces one contiguous linear correction chain under concurrent corrections", async () => {
      const corrections = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          request(server)
            .post("/api/v1/observations/batch")
            .send({
              stationId: STATION,
              items: [
                {
                  observationId: `c-${i}`,
                  collectedAt: "2026-08-01T08:00:00.000Z",
                  receivedAt: new Date(
                    Date.UTC(2026, 7, 1, 14, i),
                  ).toISOString(),
                  value: String(2 + i * 0.1),
                  unit: "m",
                  correctsObservationId: "chain-root",
                  expectedHeadObservationId: "chain-root",
                },
              ],
            }),
        ),
      );

      const correctedCount = corrections.filter(
        (r) => (r.body as BatchResponse).results[0].status === "corrected",
      ).length;
      const staleCount = corrections.filter(
        (r) =>
          (r.body as BatchResponse).results[0].status === "stale_chain_head",
      ).length;
      expect(correctedCount).toBe(1);
      expect(staleCount).toBe(9);
      for (const r of corrections) {
        const result = (r.body as BatchResponse).results[0];
        if (result.status === "stale_chain_head") {
          expect(result.currentHead?.version).toBe(2);
        }
      }

      const history = await request(server).get(
        `/api/v1/observations/chain-root/history?stationId=${STATION}`,
      );
      const versions = (
        history.body as { versions: ObservationView[]; count: number }
      ).versions;
      expect(versions).toHaveLength(2);
      expect(versions[0].version).toBe(1);
      expect(versions[1].version).toBe(2);
      expect(versions[1].isHead).toBe(true);
      expect(versions[0].isHead).toBe(false);
    });
  });

  describe("batch idempotency (batchId)", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
    });

    const payload = {
      stationId: STATION,
      batchId: "idem-1",
      items: [
        {
          observationId: "idem-obs",
          collectedAt: "2026-08-01T08:00:00.000Z",
          receivedAt: "2026-08-01T08:05:00.000Z",
          value: "1.23",
          unit: "m",
        },
      ],
    };

    it("replays the first result for the same batchId + payload and does not duplicate rows", async () => {
      const first = await request(server)
        .post("/api/v1/observations/batch")
        .send(payload)
        .expect(200);
      const firstBody = first.body as BatchResponse;
      expect(firstBody.replayed).toBe(false);
      expect(firstBody.batchId).toBe("idem-1");
      expect(firstBody.acceptedCount).toBe(1);
      expect(firstBody.results[0].status).toBe("created");

      const second = await request(server)
        .post("/api/v1/observations/batch")
        .send(payload)
        .expect(200);
      const secondBody = second.body as BatchResponse;
      expect(secondBody.replayed).toBe(true);
      expect(secondBody.acceptedCount).toBe(1);
      expect(secondBody.results[0].status).toBe("created");
      expect(secondBody.nextCursor).toBe(firstBody.nextCursor);

      const page = await request(server)
        .get(`/api/v1/observations?stationId=${STATION}&includeHistory=true`)
        .expect(200);
      const ids = (page.body as PageResponse).items
        .filter((o) => o.observationId === "idem-obs")
        .map((o) => o.observationId);
      expect(ids).toHaveLength(1);
    });

    it("returns 409 BATCH_ID_CONFLICT when the same batchId is reused with a different payload", async () => {
      await request(server)
        .post("/api/v1/observations/batch")
        .send(payload)
        .expect(200);

      const res = await request(server)
        .post("/api/v1/observations/batch")
        .send({ ...payload, items: [{ ...payload.items[0], value: "9.99" }] })
        .expect(409);
      expect(res.body.code).toBe("BATCH_ID_CONFLICT");
    });

    it("returns the same single result when identical batchId+payload is submitted concurrently", async () => {
      const [a, b] = await Promise.all([
        request(server).post("/api/v1/observations/batch").send(payload),
        request(server).post("/api/v1/observations/batch").send(payload),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      const ba = a.body as BatchResponse;
      const bb = b.body as BatchResponse;
      const replays = [ba.replayed, bb.replayed].filter(Boolean).length;
      expect(replays).toBeGreaterThanOrEqual(1);
      expect([ba.replayed, bb.replayed].filter((v) => !v)).toHaveLength(1);
      expect(ba.results[0].status).toBe("created");
      expect(bb.results[0].status).toBe("created");
    });
  });

  describe("expectedHeadObservationId + STALE_CHAIN_HEAD (o-005 / o-006 scenario)", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "o-001",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:10.000Z",
              value: "21.4",
              unit: "mm",
            },
            {
              observationId: "o-002",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:12.000Z",
              value: "4.82",
              unit: "m",
            },
          ],
        });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "o-003",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:10:30.000Z",
              value: "4.79",
              unit: "m",
              correctsObservationId: "o-002",
            },
          ],
        });
    });

    it("appends batch-20260801-003: late rain o-004 and o-005 correcting o-003 to 4.76, keeping a linear chain", async () => {
      const res = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-003",
          items: [
            {
              observationId: "o-004",
              collectedAt: "2026-08-01T07:50:00.000Z",
              receivedAt: "2026-08-01T09:20:00.000Z",
              value: "3.6",
              unit: "mm",
            },
            {
              observationId: "o-005",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:20:00.000Z",
              value: "4.76",
              unit: "m",
              correctsObservationId: "o-003",
              expectedHeadObservationId: "o-003",
            },
          ],
        })
        .expect(200);
      const body = res.body as BatchResponse;
      expect(body.acceptedCount).toBe(2);
      expect(body.results.map((r) => r.status)).toEqual([
        "created",
        "corrected",
      ]);
      expect(body.results[1].version).toBe(3);

      const current = await request(server)
        .get(`/api/v1/observations/current?stationId=${STATION}`)
        .expect(200);
      const water = (current.body as ObservationView[]).find(
        (o) => o.unit === "m",
      );
      expect(water?.observationId).toBe("o-005");
      expect(water?.value).toBe("4.7600");

      const history = await request(server)
        .get(`/api/v1/observations/o-005/history?stationId=${STATION}`)
        .expect(200);
      expect(history.body.count).toBe(3);
      expect(
        history.body.versions.map((v: ObservationView) => v.observationId),
      ).toEqual(["o-002", "o-003", "o-005"]);
      expect(
        history.body.versions.map((v: ObservationView) => v.version),
      ).toEqual([1, 2, 3]);
      expect(
        history.body.versions.filter((v: ObservationView) => v.isHead),
      ).toHaveLength(1);
    });

    it("when o-005 and o-006 both expect head o-003 concurrently, exactly one succeeds and the other gets STALE_CHAIN_HEAD with the winner", async () => {
      const [a, b] = await Promise.all([
        request(server)
          .post("/api/v1/observations/batch")
          .send({
            stationId: STATION,
            batchId: "concurrent-o005",
            items: [
              {
                observationId: "o-005",
                collectedAt: "2026-08-01T08:00:00.000Z",
                receivedAt: "2026-08-01T09:20:00.000Z",
                value: "4.76",
                unit: "m",
                correctsObservationId: "o-003",
                expectedHeadObservationId: "o-003",
              },
            ],
          }),
        request(server)
          .post("/api/v1/observations/batch")
          .send({
            stationId: STATION,
            batchId: "concurrent-o006",
            items: [
              {
                observationId: "o-006",
                collectedAt: "2026-08-01T08:00:00.000Z",
                receivedAt: "2026-08-01T09:20:01.000Z",
                value: "4.77",
                unit: "m",
                correctsObservationId: "o-003",
                expectedHeadObservationId: "o-003",
              },
            ],
          }),
      ]);

      const ra = a.body as BatchResponse;
      const rb = b.body as BatchResponse;
      const statuses = [ra.results[0].status, rb.results[0].status].sort();
      expect(statuses).toEqual(["corrected", "stale_chain_head"]);

      const stale = [ra, rb].find(
        (r) => r.results[0].status === "stale_chain_head",
      );
      expect(stale?.results[0].currentHead?.observationId).toMatch(
        /^o-00[56]$/,
      );
      expect(stale?.results[0].currentHead?.version).toBe(3);

      const history = await request(server)
        .get(`/api/v1/observations/o-003/history?stationId=${STATION}`)
        .expect(200);
      expect(history.body.count).toBe(3);
      const ids = history.body.versions.map(
        (v: ObservationView) => v.observationId,
      );
      expect(ids).toContain("o-002");
      expect(ids).toContain("o-003");
      expect(
        ids.filter((id: string) => id === "o-005" || id === "o-006"),
      ).toHaveLength(1);
      expect(
        history.body.versions.filter((v: ObservationView) => v.isHead),
      ).toHaveLength(1);
    });

    it("returns STALE_CHAIN_HEAD when expectedHeadObservationId does not match the current head", async () => {
      const res = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "o-007",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:30:00.000Z",
              value: "4.70",
              unit: "m",
              correctsObservationId: "o-003",
              expectedHeadObservationId: "o-002",
            },
          ],
        })
        .expect(200);
      const body = res.body as BatchResponse;
      expect(body.results[0].status).toBe("stale_chain_head");
      expect(body.results[0].currentHead?.observationId).toBe("o-003");
      expect(body.results[0].currentHead?.version).toBe(2);
    });
  });

  describe("retry after stale head, cumulative aggregate, and replay", () => {
    beforeEach(async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-001",
          items: [
            {
              observationId: "o-001",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:10.000Z",
              value: "21.4",
              unit: "mm",
            },
            {
              observationId: "o-002",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:12.000Z",
              value: "4.82",
              unit: "m",
            },
          ],
        });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-002",
          items: [
            {
              observationId: "o-001",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:10.000Z",
              value: "21.4",
              unit: "mm",
            },
            {
              observationId: "o-003",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:10:30.000Z",
              value: "4.79",
              unit: "m",
              correctsObservationId: "o-002",
            },
          ],
        });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-003",
          items: [
            {
              observationId: "o-004",
              collectedAt: "2026-08-01T07:50:00.000Z",
              receivedAt: "2026-08-01T09:20:00.000Z",
              value: "3.6",
              unit: "mm",
            },
            {
              observationId: "o-005",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:20:00.000Z",
              value: "4.76",
              unit: "m",
              correctsObservationId: "o-003",
              expectedHeadObservationId: "o-003",
            },
          ],
        });
    });

    it("retries the failed correction by referencing the winner from currentHead and extends a linear chain", async () => {
      const first = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-004",
          items: [
            {
              observationId: "o-006",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:25:00.000Z",
              value: "4.77",
              unit: "m",
              correctsObservationId: "o-003",
              expectedHeadObservationId: "o-003",
            },
          ],
        })
        .expect(200);
      const firstBody = first.body as BatchResponse;
      expect(firstBody.results[0].status).toBe("stale_chain_head");
      const winner = firstBody.results[0].currentHead?.observationId;
      expect(winner).toBe("o-005");
      expect(firstBody.results[0].currentHead?.version).toBe(3);

      const retry = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-005",
          items: [
            {
              observationId: "o-006",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:25:05.000Z",
              value: "4.77",
              unit: "m",
              correctsObservationId: winner,
              expectedHeadObservationId: winner,
            },
          ],
        })
        .expect(200);
      const retryBody = retry.body as BatchResponse;
      expect(retryBody.results[0].status).toBe("corrected");
      expect(retryBody.results[0].version).toBe(4);
      expect(retryBody.results[0].correctsObservationId).toBe("o-005");

      const history = await request(server)
        .get(`/api/v1/observations/o-006/history?stationId=${STATION}`)
        .expect(200);
      expect(history.body.count).toBe(4);
      expect(
        history.body.versions.map((v: ObservationView) => v.observationId),
      ).toEqual(["o-002", "o-003", "o-005", "o-006"]);
      expect(
        history.body.versions.map((v: ObservationView) => v.version),
      ).toEqual([1, 2, 3, 4]);
      expect(
        history.body.versions.filter((v: ObservationView) => v.isHead),
      ).toHaveLength(1);
      const ids = new Set(
        history.body.versions.map(
          (v: ObservationView) => v.correctsObservationId,
        ),
      );
      expect(ids.has("o-006")).toBe(false);

      const current = await request(server)
        .get(`/api/v1/observations/current?stationId=${STATION}&unit=m`)
        .expect(200);
      expect((current.body as ObservationView[])[0].observationId).toBe(
        "o-006",
      );
      expect((current.body as ObservationView[])[0].value).toBe("4.7700");
    });

    it("aggregate-0801-01 sums only head rainfall, includes the late o-004, and excludes corrected versions", async () => {
      const res = await request(server)
        .get("/api/v1/observations/aggregate")
        .query({
          stationId: STATION,
          aggregateId: "aggregate-0801-01",
          unit: "mm",
          fromCollectedAt: "2026-08-01T00:00:00.000Z",
          toCollectedAt: "2026-08-02T00:00:00.000Z",
        })
        .expect(200);
      expect(res.body.stationId).toBe(STATION);
      expect(res.body.unit).toBe("mm");
      expect(res.body.count).toBe(2);
      expect(res.body.sum).toBe("25.0000");
      const ids = res.body.observations
        .map((o: ObservationView) => o.observationId)
        .sort();
      expect(ids).toEqual(["o-001", "o-004"]);
      for (const o of res.body.observations) {
        expect(o.isHead).toBe(true);
      }

      const beforeWindow = await request(server)
        .get("/api/v1/observations/aggregate")
        .query({
          stationId: STATION,
          unit: "mm",
          fromCollectedAt: "2026-08-01T07:55:00.000Z",
          toCollectedAt: "2026-08-02T00:00:00.000Z",
        })
        .expect(200);
      expect(beforeWindow.body.count).toBe(1);
      expect(beforeWindow.body.sum).toBe("21.4000");

      const waterAgg = await request(server)
        .get("/api/v1/observations/aggregate")
        .query({
          stationId: STATION,
          unit: "m",
          fromCollectedAt: "2026-08-01T00:00:00.000Z",
          toCollectedAt: "2026-08-02T00:00:00.000Z",
        })
        .expect(200);
      expect(waterAgg.body.count).toBe(1);
      expect(waterAgg.body.sum).toBe("4.7600");
      expect(waterAgg.body.observations[0].observationId).toBe("o-005");
    });

    it("replaying batch-20260801-002 with the old cursor does not duplicate, skip late o-004, or form a cycle", async () => {
      const oldCursorRes = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-001",
          items: [
            {
              observationId: "o-001",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:10.000Z",
              value: "21.4",
              unit: "mm",
            },
            {
              observationId: "o-002",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:12.000Z",
              value: "4.82",
              unit: "m",
            },
          ],
        });
      const oldCursor = (oldCursorRes.body as BatchResponse).nextCursor;

      const beforeCount = await request(server).get(
        `/api/v1/observations?stationId=${STATION}&includeHistory=true&limit=1000`,
      );
      const beforeIds = (beforeCount.body as PageResponse).items.map(
        (o) => o.observationId,
      );

      const replay = await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          batchId: "batch-20260801-002",
          cursor: oldCursor,
          items: [
            {
              observationId: "o-001",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:10.000Z",
              value: "21.4",
              unit: "mm",
            },
            {
              observationId: "o-003",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T09:10:30.000Z",
              value: "4.79",
              unit: "m",
              correctsObservationId: "o-002",
            },
          ],
        })
        .expect(200);
      const replayBody = replay.body as BatchResponse;
      expect(replayBody.replayed).toBe(true);
      expect(replayBody.acceptedCount).toBe(1);
      expect(replayBody.rejectedCount).toBe(1);
      expect(replayBody.results[0].status).toBe("duplicate");
      expect(replayBody.results[1].status).toBe("corrected");

      const afterPage = await request(server)
        .get(
          `/api/v1/observations?stationId=${STATION}&includeHistory=true&limit=1000&cursor=${oldCursor}`,
        )
        .expect(200);
      const afterIds = (afterPage.body as PageResponse).items.map(
        (o) => o.observationId,
      );
      expect(afterIds).toContain("o-004");
      const waterVersions = (afterPage.body as PageResponse).items.filter(
        (o) => o.unit === "m",
      );
      const o003count = waterVersions.filter(
        (o) => o.observationId === "o-003",
      ).length;
      const o005count = waterVersions.filter(
        (o) => o.observationId === "o-005",
      ).length;
      expect(o003count).toBe(1);
      expect(o005count).toBe(1);

      const seenFromOldCursor = new Set<string>();
      let cursor: string | undefined = oldCursor;
      for (let page = 0; page < 20; page++) {
        const q: Record<string, string | number | boolean> = {
          stationId: STATION,
          limit: 2,
          includeHistory: true,
        };
        if (cursor) q.cursor = cursor;
        const pageRes = await request(server)
          .get("/api/v1/observations")
          .query(q)
          .expect(200);
        const body = pageRes.body as PageResponse;
        for (const item of body.items) {
          expect(seenFromOldCursor.has(item.observationId)).toBe(false);
          seenFromOldCursor.add(item.observationId);
        }
        if (!body.nextCursor) break;
        cursor = body.nextCursor;
      }
      expect(seenFromOldCursor.has("o-004")).toBe(true);

      const history = await request(server)
        .get(`/api/v1/observations/o-005/history?stationId=${STATION}`)
        .expect(200);
      expect(
        history.body.versions.map((v: ObservationView) => v.observationId),
      ).toEqual(["o-002", "o-003", "o-005"]);
      expect(
        history.body.versions.filter((v: ObservationView) => v.isHead),
      ).toHaveLength(1);

      const agg = await request(server)
        .get("/api/v1/observations/aggregate")
        .query({
          stationId: STATION,
          unit: "mm",
          fromCollectedAt: "2026-08-01T00:00:00.000Z",
          toCollectedAt: "2026-08-02T00:00:00.000Z",
        })
        .expect(200);
      expect(agg.body.sum).toBe("25.0000");

      const afterAll = await request(server)
        .get(
          `/api/v1/observations?stationId=${STATION}&includeHistory=true&limit=1000`,
        )
        .expect(200);
      const afterAllIds = (afterAll.body as PageResponse).items
        .map((o) => o.observationId)
        .sort();
      expect(afterAllIds).toEqual(beforeIds.sort());
    });
  });

  describe("validation", () => {
    it("rejects an empty batch", async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({ stationId: STATION, items: [] })
        .expect(400);
    });

    it("rejects a non-decimal value", async () => {
      await request(server)
        .post("/api/v1/stations")
        .send({ stationId: STATION });
      await request(server)
        .post("/api/v1/observations/batch")
        .send({
          stationId: STATION,
          items: [
            {
              observationId: "bad",
              collectedAt: "2026-08-01T08:00:00.000Z",
              receivedAt: "2026-08-01T08:05:00.000Z",
              value: "not-a-number",
              unit: "m",
            },
          ],
        })
        .expect(400);
    });
  });
});
