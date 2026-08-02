import { PrismaClient, StationType } from '@prisma/client';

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

  // eslint-disable-next-line no-console
  console.log('Seed complete: station-cd-17 with o-001, o-002 and correction o-003');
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
