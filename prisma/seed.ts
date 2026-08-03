import { Prisma, PrismaClient, StationType } from '@prisma/client';
import { hashPayload } from '../src/common/payload-hash';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const stationId = 'station-cd-17';

  await prisma.station.upsert({
    where: { id: stationId },
    update: {},
    create: {
      id: stationId,
      name: '成都 17 号水雨情站',
      type: StationType.WATER_LEVEL,
      description: 'Seed station for the o-001 / o-002 / o-003 scenario',
    },
  });

  // First batch: original rainfall o-001 and original water level o-002.
  // Independent collection / reception times and breakpoint tokens.
  const firstCollected = new Date('2026-08-01T10:00:00.000Z');
  const firstReceived = new Date('2026-08-01T10:05:00.000Z');

  const o001 = await prisma.observation.upsert({
    where: { stationId_obsId: { stationId, obsId: 'o-001' } },
    update: {},
    create: {
      obsId: 'o-001',
      stationId,
      collectedAt: firstCollected,
      receivedAt: firstReceived,
      value: 21.4,
      unit: 'mm',
      breakpointToken: 'bp-batch1-001',
      rootId: 0n,
      version: 1,
    },
  });
  if (o001.rootId !== o001.id) {
    await prisma.observation.update({
      where: { id: o001.id },
      data: { rootId: o001.id },
    });
  }

  const o002 = await prisma.observation.upsert({
    where: { stationId_obsId: { stationId, obsId: 'o-002' } },
    update: {},
    create: {
      obsId: 'o-002',
      stationId,
      collectedAt: firstCollected,
      receivedAt: firstReceived,
      value: 4.82,
      unit: 'm',
      breakpointToken: 'bp-batch1-002',
      rootId: 0n,
      version: 1,
    },
  });
  if (o002.rootId !== o002.id) {
    await prisma.observation.update({
      where: { id: o002.id },
      data: { rootId: o002.id },
    });
  }

  // Second batch: retransmitted (duplicate) o-001 is idempotently skipped by
  // the API; here we only create the correction o-003 that fixes o-002 to 4.79m.
  const o003Exists = await prisma.observation.findUnique({
    where: { stationId_obsId: { stationId, obsId: 'o-003' } },
  });
  if (!o003Exists) {
    await prisma.observation.create({
      data: {
        obsId: 'o-003',
        stationId,
        collectedAt: new Date('2026-08-01T10:00:00.000Z'),
        receivedAt: new Date('2026-08-01T11:30:00.000Z'),
        value: 4.79,
        unit: 'm',
        breakpointToken: 'bp-batch2-003',
        correctsId: o002.id,
        rootId: o002.id,
        version: 2,
      },
    });
  }
  const o003 = await prisma.observation.findUniqueOrThrow({
    where: { stationId_obsId: { stationId, obsId: 'o-003' } },
  });

  // Third batch (batch-20260801-003):
  //  - o-004: a late rainfall observation collected at 07:50Z, received at 09:20Z
  //  - o-005: a correction that moves the water-level chain head from o-003
  //           (4.79 m) to 4.76 m, asserting o-003 as the expected head.
  const o004Exists = await prisma.observation.findUnique({
    where: { stationId_obsId: { stationId, obsId: 'o-004' } },
  });
  if (!o004Exists) {
    const o004 = await prisma.observation.create({
      data: {
        obsId: 'o-004',
        stationId,
        collectedAt: new Date('2026-08-01T07:50:00.000Z'),
        receivedAt: new Date('2026-08-01T09:20:00.000Z'),
        value: 6.2,
        unit: 'mm',
        breakpointToken: 'bp-batch3-004',
        rootId: 0n,
        version: 1,
      },
    });
    if (o004.rootId !== o004.id) {
      await prisma.observation.update({
        where: { id: o004.id },
        data: { rootId: o004.id },
      });
    }
  }

  const o005Exists = await prisma.observation.findUnique({
    where: { stationId_obsId: { stationId, obsId: 'o-005' } },
  });
  if (!o005Exists) {
    await prisma.observation.create({
      data: {
        obsId: 'o-005',
        stationId,
        collectedAt: new Date('2026-08-01T10:00:00.000Z'),
        receivedAt: new Date('2026-08-01T12:10:00.000Z'),
        value: 4.76,
        unit: 'm',
        breakpointToken: 'bp-batch3-005',
        correctsId: o003.id,
        rootId: o003.rootId,
        version: 3,
      },
    });
  }

  // Record batch idempotency markers. Each hash uses the same canonicalization
  // as the runtime so an identical replay through the API returns the stored
  // result instead of inserting duplicates.
  async function recordBatch(
    batchId: string,
    payload: Parameters<typeof hashPayload>[0],
    result: Record<string, unknown>,
  ): Promise<void> {
    const exists = await prisma.batchRequest.findUnique({
      where: { stationId_batchId: { stationId, batchId } },
    });
    if (!exists) {
      await prisma.batchRequest.create({
        data: {
          batchId,
          stationId,
          payloadHash: hashPayload(payload),
          itemCount: payload.length,
          result: result as Prisma.InputJsonValue,
        },
      });
    }
  }

  // batch-20260801-001: original o-001 (rain) and o-002 (water level).
  await recordBatch(
    'batch-20260801-001',
    [
      {
        obsId: 'o-001',
        value: 21.4,
        unit: 'mm',
        collectedAt: '2026-08-01T10:00:00.000Z',
        receivedAt: '2026-08-01T10:05:00.000Z',
        breakpointToken: 'bp-batch1-001',
      },
      {
        obsId: 'o-002',
        value: 4.82,
        unit: 'm',
        collectedAt: '2026-08-01T10:00:00.000Z',
        receivedAt: '2026-08-01T10:05:00.000Z',
        breakpointToken: 'bp-batch1-002',
      },
    ],
    {
      inserted: 2,
      duplicatesSkipped: 0,
      correctionsAppended: 0,
      insertedObsIds: ['o-001', 'o-002'],
      duplicateObsIds: [],
    },
  );

  // batch-20260801-002: retransmitted duplicate o-001 (skipped) plus the
  // correction o-003 that fixes o-002 to 4.79 m. Replaying this batch is the
  // scenario requested for idempotency testing.
  await recordBatch(
    'batch-20260801-002',
    [
      {
        obsId: 'o-001',
        value: 21.4,
        unit: 'mm',
        collectedAt: '2026-08-01T10:00:00.000Z',
        receivedAt: '2026-08-01T10:05:00.000Z',
        breakpointToken: 'bp-batch1-001',
      },
      {
        obsId: 'o-003',
        value: 4.79,
        unit: 'm',
        collectedAt: '2026-08-01T10:00:00.000Z',
        receivedAt: '2026-08-01T11:30:00.000Z',
        breakpointToken: 'bp-batch2-003',
        correctsObsId: 'o-002',
      },
    ],
    {
      inserted: 1,
      duplicatesSkipped: 1,
      correctionsAppended: 1,
      insertedObsIds: ['o-003'],
      duplicateObsIds: ['o-001'],
    },
  );

  // Record the batch idempotency marker for batch-20260801-003. The payload
  // hash is computed with the same canonicalization used at runtime so that an
  // identical replay through the API is recognized and the result replayed.
  const batch3Id = 'batch-20260801-003';
  const batch3Payload = [
    {
      obsId: 'o-004',
      value: 6.2,
      unit: 'mm',
      collectedAt: '2026-08-01T07:50:00.000Z',
      receivedAt: '2026-08-01T09:20:00.000Z',
      breakpointToken: 'bp-batch3-004',
    },
    {
      obsId: 'o-005',
      value: 4.76,
      unit: 'm',
      collectedAt: '2026-08-01T10:00:00.000Z',
      receivedAt: '2026-08-01T12:10:00.000Z',
      breakpointToken: 'bp-batch3-005',
      correctsObsId: 'o-003',
      expectedHeadObservationId: 'o-003',
    },
  ];
  const batch3Exists = await prisma.batchRequest.findUnique({
    where: { stationId_batchId: { stationId, batchId: batch3Id } },
  });
  if (!batch3Exists) {
    const o004 = await prisma.observation.findUniqueOrThrow({
      where: { stationId_obsId: { stationId, obsId: 'o-004' } },
    });
    const o005 = await prisma.observation.findUniqueOrThrow({
      where: { stationId_obsId: { stationId, obsId: 'o-005' } },
    });
    await prisma.batchRequest.create({
      data: {
        batchId: batch3Id,
        stationId,
        payloadHash: hashPayload(batch3Payload),
        itemCount: batch3Payload.length,
        result: {
          inserted: 2,
          duplicatesSkipped: 0,
          correctionsAppended: 1,
          insertedObsIds: [o004.obsId, o005.obsId],
          duplicateObsIds: [],
        },
      },
    });
  }

  // eslint-disable-next-line no-console
  console.log(
    'Seed complete: station-cd-17 with o-001, o-002, o-003, o-004 and correction o-005 (batch-20260801-003)',
  );
}

main()
  .catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
