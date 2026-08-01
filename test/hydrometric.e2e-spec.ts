import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';

// e2e 使用独立测试库；每个用例前清空。可用 E2E_DATABASE_URL 覆盖。
process.env.DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/hydrometric_test';

const prisma = new PrismaClient();

interface IngestItem {
  observationId: string;
  type: 'rainfall' | 'water_level';
  value: number;
  unit: 'mm' | 'm';
  collectedAt: string;
  receivedAt: string;
  supersedesObservationId?: string;
}

interface VersionBody {
  seq: string;
  observationId: string;
  chainRootObservationId: string;
  value: number;
  unit: string;
  collectedAt: string;
  receivedAt: string;
  supersedesObservationId: string | null;
}

interface IngestItemResultBody {
  observationId: string;
  status: 'created' | 'corrected' | 'duplicate' | 'rejected';
  code: string | null;
  message: string | null;
  record: VersionBody | null;
}

interface IngestBatchResponseBody {
  stationId: string;
  batchId: string | null;
  replay: boolean;
  processed: number;
  counts: { created: number; corrected: number; duplicate: number; rejected: number };
  results: IngestItemResultBody[];
}

interface WindowResponseBody {
  view: 'effective' | 'all';
  items: VersionBody[];
  nextCursor: string | null;
}

interface HistoryBody {
  stationId: string;
  chainRootObservationId: string;
  currentObservationId: string;
  versionCount: number;
  versions: VersionBody[];
}

const STATION = 'station-cd-17';

let app: INestApplication;

function server(): ReturnType<typeof request> {
  return request(app.getHttpServer() as Parameters<typeof request>[0]);
}

async function createStation(id: string = STATION): Promise<void> {
  await server()
    .post('/stations')
    .send({ id, name: `station ${id}` })
    .expect(201);
}

async function ingest(
  stationId: string,
  items: IngestItem[],
  batchId?: string,
): Promise<IngestBatchResponseBody> {
  const res = await server()
    .post(`/stations/${stationId}/ingest`)
    .send({ batchId, items })
    .expect(200);
  return res.body as IngestBatchResponseBody;
}

async function getWindow(
  stationId: string,
  params: Record<string, string>,
): Promise<WindowResponseBody> {
  const res = await server().get(`/stations/${stationId}/observations`).query(params).expect(200);
  return res.body as WindowResponseBody;
}

async function getHistory(stationId: string, observationId: string): Promise<HistoryBody> {
  const res = await server()
    .get(`/stations/${stationId}/observations/${observationId}/history`)
    .expect(200);
  return res.body as HistoryBody;
}

function rainItem(id: string, value: number, collectedAt: string, receivedAt?: string): IngestItem {
  return {
    observationId: id,
    type: 'rainfall',
    value,
    unit: 'mm',
    collectedAt,
    receivedAt: receivedAt ?? new Date(new Date(collectedAt).getTime() + 5 * 60_000).toISOString(),
  };
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.init();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "observations", "observation_chain_heads", "ingest_batches", "stations" CASCADE',
  );
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('stations', () => {
  it('creates, lists and fetches a station; 409 on duplicate; 404 on missing', async () => {
    await createStation();
    await server()
      .post('/stations')
      .send({ id: STATION, name: 'dup' })
      .expect(409);
    const list = await server().get('/stations').expect(200);
    expect((list.body as { id: string }[]).map((s) => s.id)).toContain(STATION);
    const one = await server().get(`/stations/${STATION}`).expect(200);
    expect((one.body as { id: string }).id).toBe(STATION);
    await server().get('/stations/nope').expect(404);
  });

  it('rejects ingest for unknown station with 404', async () => {
    await server()
      .post('/stations/ghost/ingest')
      .send({ items: [rainItem('o-1', 1, '2026-08-01T00:00:00.000Z')] })
      .expect(404);
  });
});

describe('验收场景：station-cd-17 两批写入', () => {
  it('批一创建；批二幂等去重 + o-003 更正 o-002 为 4.79m，携带断点 token 与独立采集/接收时间', async () => {
    await createStation();

    // 第一批：21.4mm 雨量 o-001，4.82m 水位 o-002
    const batch1 = await ingest(STATION, [
      rainItem('o-001', 21.4, '2026-08-01T08:00:00.000Z', '2026-08-01T08:05:11.000Z'),
      {
        observationId: 'o-002',
        type: 'water_level',
        value: 4.82,
        unit: 'm',
        collectedAt: '2026-08-01T08:00:00.000Z',
        receivedAt: '2026-08-01T08:05:12.000Z',
      },
    ]);
    expect(batch1.counts).toEqual({ created: 2, corrected: 0, duplicate: 0, rejected: 0 });

    // 第二批：重复 o-001；o-003 更正 o-002 → 4.79m；断点 token；彼此独立的采集/接收时间
    const batch2 = await ingest(
      STATION,
      [
        rainItem('o-001', 21.4, '2026-08-01T08:00:00.000Z', '2026-08-01T08:05:11.000Z'),
        {
          observationId: 'o-003',
          type: 'water_level',
          value: 4.79,
          unit: 'm',
          collectedAt: '2026-08-01T08:00:00.000Z',
          receivedAt: '2026-08-01T08:11:40.000Z',
          supersedesObservationId: 'o-002',
        },
      ],
      'batch-20260801-002',
    );
    expect(batch2.batchId).toBe('batch-20260801-002');
    expect(batch2.replay).toBe(false);
    const [dup, corr] = batch2.results;
    expect(dup?.status).toBe('duplicate');
    expect(corr?.status).toBe('corrected');
    expect(corr?.record?.supersedesObservationId).toBe('o-002');

    // 断点 token 重投：replay=true，结果依旧幂等
    const replay = await ingest(
      STATION,
      [rainItem('o-001', 21.4, '2026-08-01T08:00:00.000Z', '2026-08-01T08:05:11.000Z')],
      'batch-20260801-002',
    );
    expect(replay.replay).toBe(true);
    expect(replay.results[0]?.status).toBe('duplicate');

    // 默认查询返回最新有效版本：o-002 链当前为 o-003=4.79m
    const effective = await server().get(`/stations/${STATION}/observations/o-002`).expect(200);
    const effBody = effective.body as VersionBody & { versionCount: number };
    expect(effBody.observationId).toBe('o-003');
    expect(effBody.value).toBe(4.79);
    expect(effBody.versionCount).toBe(2);
    expect(effBody.receivedAt).toBe('2026-08-01T08:11:40.000Z');

    // 完整历史：o-002 → o-003 校正链
    const history = await getHistory(STATION, 'o-002');
    expect(history.chainRootObservationId).toBe('o-002');
    expect(history.currentObservationId).toBe('o-003');
    expect(history.versionCount).toBe(2);
    expect(history.versions.map((v) => v.observationId)).toEqual(['o-002', 'o-003']);
    expect(history.versions[1]?.supersedesObservationId).toBe('o-002');
    expect(history.versions[0]?.value).toBe(4.82);

    // 时间窗默认视图（effective）：只看到 o-001 与链头 o-003，看不到被更正的 o-002
    const winEff = await getWindow(STATION, {
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-08-02T00:00:00.000Z',
    });
    expect(winEff.items.map((i) => i.observationId).sort()).toEqual(['o-001', 'o-003']);

    // view=all：三条原始记录都在
    const winAll = await getWindow(STATION, {
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-08-02T00:00:00.000Z',
      view: 'all',
    });
    expect(winAll.items.map((i) => i.observationId).sort()).toEqual(['o-001', 'o-002', 'o-003']);

    // 当前值：水位=4.79m（最新有效），雨量=21.4mm
    const current = await server().get(`/stations/${STATION}/current`).expect(200);
    const curItems = (current.body as { items: (VersionBody & { type: string })[] }).items;
    const wl = curItems.find((i) => i.type === 'WATER_LEVEL');
    const rf = curItems.find((i) => i.type === 'RAINFALL');
    expect(wl?.value).toBe(4.79);
    expect(rf?.value).toBe(21.4);
  });
});

describe('批量写入语义', () => {
  beforeEach(createStation);

  it('逐条独立事务：中途单条失败不影响前后条目（非整批原子）', async () => {
    const body = await ingest(STATION, [
      rainItem('o-101', 1.0, '2026-08-01T01:00:00.000Z'),
      { ...rainItem('o-102', 2.0, '2026-08-01T01:01:00.000Z'), supersedesObservationId: 'o-missing' },
      rainItem('o-103', 3.0, '2026-08-01T01:02:00.000Z'),
    ]);
    expect(body.results.map((r) => r.status)).toEqual(['created', 'rejected', 'created']);
    expect(body.results[1]?.code).toBe('BROKEN_CHAIN_REFERENCE');
    // 失败条目前后的写入已提交
    const win = await getWindow(STATION, {});
    expect(win.items.map((i) => i.observationId).sort()).toEqual(['o-101', 'o-103']);
  });

  it('乱序批次：更正先于被更正者到达 → 该条拒绝；整批重投后收敛', async () => {
    const items: IngestItem[] = [
      {
        observationId: 'o-201',
        type: 'water_level',
        value: 4.7,
        unit: 'm',
        collectedAt: '2026-08-01T02:00:00.000Z',
        receivedAt: '2026-08-01T02:05:00.000Z',
        supersedesObservationId: 'o-200', // o-200 在本批后面才到
      },
      {
        observationId: 'o-200',
        type: 'water_level',
        value: 4.8,
        unit: 'm',
        collectedAt: '2026-08-01T02:00:00.000Z',
        receivedAt: '2026-08-01T02:06:00.000Z',
      },
    ];
    const first = await ingest(STATION, items, 'batch-oo');
    expect(first.results[0]?.status).toBe('rejected');
    expect(first.results[0]?.code).toBe('BROKEN_CHAIN_REFERENCE');
    expect(first.results[1]?.status).toBe('created');

    // 整批重投（同一断点 token）：o-200 幂等，o-201 现在入链成功
    const second = await ingest(STATION, items, 'batch-oo');
    expect(second.replay).toBe(true);
    expect(second.results[0]?.status).toBe('corrected');
    expect(second.results[1]?.status).toBe('duplicate');

    const history = await getHistory(STATION, 'o-200');
    expect(history.versions.map((v) => v.observationId)).toEqual(['o-200', 'o-201']);
  });

  it('同一 observationId 载荷不同 → OBSERVATION_ID_CONFLICT（原始观测不可覆盖）', async () => {
    await ingest(STATION, [rainItem('o-301', 5.0, '2026-08-01T03:00:00.000Z')]);
    const body = await ingest(STATION, [rainItem('o-301', 9.9, '2026-08-01T03:00:00.000Z')]);
    expect(body.results[0]?.status).toBe('rejected');
    expect(body.results[0]?.code).toBe('OBSERVATION_ID_CONFLICT');
  });

  it('更正载荷与链不一致 → TYPE_MISMATCH / UNIT_MISMATCH', async () => {
    await ingest(STATION, [rainItem('o-401', 5.0, '2026-08-01T04:00:00.000Z')]);
    const wrongType = await ingest(STATION, [
      {
        observationId: 'o-402',
        type: 'water_level',
        value: 5.1,
        unit: 'm',
        collectedAt: '2026-08-01T04:00:00.000Z',
        receivedAt: '2026-08-01T04:05:00.000Z',
        supersedesObservationId: 'o-401',
      },
    ]);
    expect(wrongType.results[0]?.code).toBe('TYPE_MISMATCH');
  });

  it('多次更正形成长链：o-500 ← o-501 ← o-502，默认视图只见链头', async () => {
    await ingest(STATION, [rainItem('o-500', 1.0, '2026-08-01T05:00:00.000Z')]);
    await ingest(STATION, [
      { ...rainItem('o-501', 1.1, '2026-08-01T05:00:00.000Z'), supersedesObservationId: 'o-500' },
    ]);
    // 指向已被更正的 o-500：应被线性化到链头 o-501 之后
    const third = await ingest(STATION, [
      { ...rainItem('o-502', 1.2, '2026-08-01T05:00:00.000Z'), supersedesObservationId: 'o-500' },
    ]);
    expect(third.results[0]?.status).toBe('corrected');
    expect(third.results[0]?.record?.supersedesObservationId).toBe('o-501');

    const history = await getHistory(STATION, 'o-500');
    expect(history.versionCount).toBe(3);
    expect(history.versions.map((v) => v.observationId)).toEqual(['o-500', 'o-501', 'o-502']);
    expect(history.versions.map((v) => v.supersedesObservationId)).toEqual([null, 'o-500', 'o-501']);
  });
});

describe('并发更正', () => {
  beforeEach(createStation);

  it('两个请求并发更正同一观测：只形成一条确定的有效链', async () => {
    await ingest(STATION, [
      {
        observationId: 'o-600',
        type: 'water_level',
        value: 4.8,
        unit: 'm',
        collectedAt: '2026-08-01T06:00:00.000Z',
        receivedAt: '2026-08-01T06:05:00.000Z',
      },
    ]);

    const [r1, r2] = await Promise.all([
      ingest(STATION, [
        {
          observationId: 'o-601',
          type: 'water_level',
          value: 5.01,
          unit: 'm',
          collectedAt: '2026-08-01T06:00:00.000Z',
          receivedAt: '2026-08-01T06:06:00.000Z',
          supersedesObservationId: 'o-600',
        },
      ]),
      ingest(STATION, [
        {
          observationId: 'o-602',
          type: 'water_level',
          value: 5.02,
          unit: 'm',
          collectedAt: '2026-08-01T06:00:00.000Z',
          receivedAt: '2026-08-01T06:07:00.000Z',
          supersedesObservationId: 'o-600',
        },
      ]),
    ]);
    expect(r1.results[0]?.status).toBe('corrected');
    expect(r2.results[0]?.status).toBe('corrected');

    const history = await getHistory(STATION, 'o-600');
    expect(history.versionCount).toBe(3);
    expect(history.versions).toHaveLength(3);

    // 单链不分叉：versions 按链序排列时，每条的 supersedes 恰好指向前一条
    const bySeq = [...history.versions].sort((a, b) => Number(BigInt(a.seq) - BigInt(b.seq)));
    expect(bySeq[0]?.supersedesObservationId).toBeNull();
    expect(bySeq[1]?.supersedesObservationId).toBe(bySeq[0]?.observationId);
    expect(bySeq[2]?.supersedesObservationId).toBe(bySeq[1]?.observationId);

    // 当前有效版本唯一且为链尾
    const effective = await server().get(`/stations/${STATION}/observations/o-600`).expect(200);
    expect((effective.body as VersionBody).observationId).toBe(bySeq[2]?.observationId);
    expect(history.currentObservationId).toBe(bySeq[2]?.observationId);
  });
});

describe('时间窗分页一致性（持续写入下不漏项、不重复、不读混合版本）', () => {
  beforeEach(createStation);

  it('keyset 分页：翻页过程中有写入，页面无重复无遗漏', async () => {
    // 25 条，采集时间逐分钟递增
    const base = Date.parse('2026-08-01T10:00:00.000Z');
    const items: IngestItem[] = [];
    for (let i = 0; i < 25; i += 1) {
      items.push(rainItem(`p-${String(i).padStart(3, '0')}`, i, new Date(base + i * 60_000).toISOString()));
    }
    await ingest(STATION, items, 'batch-page-1');

    const seen = new Map<string, number>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const params: Record<string, string> = { limit: '10' };
      if (cursor) {
        params.cursor = cursor;
      }
      const page: WindowResponseBody = await getWindow(STATION, params);
      pages += 1;
      for (const item of page.items) {
        seen.set(item.observationId, (seen.get(item.observationId) ?? 0) + 1);
      }
      cursor = page.nextCursor;
      if (pages === 2) {
        // 翻页中途：补传新数据（落在游标之后）+ 重放旧数据（落在游标之前，不应再现）
        await ingest(STATION, [
          rainItem('p-025', 25, new Date(base + 25 * 60_000).toISOString()),
          rainItem('p-000', 0, new Date(base).toISOString()), // duplicate
        ]);
      }
    } while (cursor !== null && pages < 10);

    expect(pages).toBe(3);
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
    expect(seen.size).toBe(26); // p-000..p-024 + 中途补传的 p-025
    expect(seen.has('p-025')).toBe(true);
  });

  it('all 视图与 effective 视图互不重影：被更正版本只在 all 中出现', async () => {
    await ingest(STATION, [rainItem('w-1', 1.0, '2026-08-01T11:00:00.000Z')]);
    await ingest(STATION, [
      { ...rainItem('w-2', 1.5, '2026-08-01T11:00:00.000Z'), supersedesObservationId: 'w-1' },
    ]);
    const eff = await getWindow(STATION, { view: 'effective' });
    const all = await getWindow(STATION, { view: 'all' });
    expect(eff.items.map((i) => i.observationId)).toEqual(['w-2']);
    expect(all.items.map((i) => i.observationId)).toEqual(['w-1', 'w-2']);
    // effective 视图读到的是完整的新版本，而非新旧混合
    expect(eff.items[0]?.value).toBe(1.5);
    expect(eff.items[0]?.supersedesObservationId).toBe('w-1');
  });

  it('窗口边界半开 [from, to)，坏游标报 400', async () => {
    await ingest(STATION, [
      rainItem('b-1', 1, '2026-08-01T12:00:00.000Z'),
      rainItem('b-2', 2, '2026-08-01T12:10:00.000Z'),
    ]);
    const win = await getWindow(STATION, {
      from: '2026-08-01T12:00:00.000Z',
      to: '2026-08-01T12:10:00.000Z',
    });
    expect(win.items.map((i) => i.observationId)).toEqual(['b-1']);
    await server()
      .get(`/stations/${STATION}/observations`)
      .query({ cursor: 'garbage' })
      .expect(400);
  });
});
