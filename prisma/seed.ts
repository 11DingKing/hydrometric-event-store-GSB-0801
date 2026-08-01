import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { StationsService } from '../src/stations/stations.service';
import { ObservationsService } from '../src/observations/observations.service';

const STATION_ID = 'station-cd-17';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });

  const stations = app.get(StationsService);
  const observations = app.get(ObservationsService);

  const existing = await stations.exists(STATION_ID);
  if (!existing) {
    await stations.create({ stationId: STATION_ID, name: '成都 17 号水雨情站' });
    console.log(`[seed] station created: ${STATION_ID}`);
  } else {
    console.log(`[seed] station already exists: ${STATION_ID}`);
  }

  const batch1 = await observations.batchWrite({
    stationId: STATION_ID,
    items: [
      {
        observationId: 'o-001',
        collectedAt: '2026-08-01T08:00:00.000Z',
        receivedAt: '2026-08-01T08:05:10.000Z',
        value: '21.4',
        unit: 'mm',
      },
      {
        observationId: 'o-002',
        collectedAt: '2026-08-01T08:00:00.000Z',
        receivedAt: '2026-08-01T08:05:12.000Z',
        value: '4.82',
        unit: 'm',
      },
    ],
  });
  console.log('[seed] batch 1 results:', JSON.stringify(batch1, null, 2));

  const batch2 = await observations.batchWrite({
    stationId: STATION_ID,
    cursor: batch1.nextCursor,
    items: [
      {
        observationId: 'o-001',
        collectedAt: '2026-08-01T08:00:00.000Z',
        receivedAt: '2026-08-01T08:05:10.000Z',
        value: '21.4',
        unit: 'mm',
      },
      {
        observationId: 'o-003',
        collectedAt: '2026-08-01T08:00:00.000Z',
        receivedAt: '2026-08-01T09:10:30.000Z',
        value: '4.79',
        unit: 'm',
        correctsObservationId: 'o-002',
      },
    ],
  });
  console.log('[seed] batch 2 results:', JSON.stringify(batch2, null, 2));

  const current = await observations.findCurrent(STATION_ID);
  console.log('[seed] current values:', JSON.stringify(current, null, 2));

  const history = await observations.findHistory(STATION_ID, 'o-003');
  console.log('[seed] o-003 correction chain history:', JSON.stringify(history, null, 2));

  await app.close();
}

bootstrap().catch((error: unknown) => {
  console.error('[seed] failed:', error);
  process.exit(1);
});
