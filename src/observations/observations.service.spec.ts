import { NotFoundException } from '@nestjs/common';
import { MeasurementType, Observation, Prisma, Station } from '@prisma/client';
import { ObservationsService } from './observations.service';
import {
  CorrectionTargetUnavailableError,
  ObservationsRepository,
} from './observations.repository';
import { StationsRepository } from '../stations/stations.repository';
import { IngestOutcome } from './dto/ingest-result.dto';
import { ObservationInputDto } from './dto/ingest-batch.dto';

/**
 * Unit tests for ingest classification. The repository is fully mocked, so
 * these run without a database and pin down the per-record outcome semantics.
 */
describe('ObservationsService (ingest classification)', () => {
  let service: ObservationsService;
  let repo: jest.Mocked<ObservationsRepository>;
  let stations: jest.Mocked<StationsRepository>;

  const station: Station = {
    id: 'station-cd-17',
    name: 'test',
    latitude: null,
    longitude: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const makeRow = (overrides: Partial<Observation>): Observation => ({
    seq: 1n,
    observationId: 'o-001',
    stationId: 'station-cd-17',
    collectedAt: new Date('2026-08-01T09:00:00.000Z'),
    receivedAt: new Date('2026-08-01T09:05:00.000Z'),
    value: new Prisma.Decimal('21.4'),
    unit: 'mm',
    measurementType: MeasurementType.RAINFALL,
    correctsObservationId: null,
    supersededBy: null,
    resumeToken: null,
    createdAt: new Date(),
    ...overrides,
  });

  const original: ObservationInputDto = {
    observationId: 'o-001',
    measurementType: MeasurementType.RAINFALL,
    value: 21.4,
    unit: 'mm',
    collectedAt: '2026-08-01T09:00:00.000Z',
    receivedAt: '2026-08-01T09:05:00.000Z',
  };

  beforeEach(() => {
    repo = {
      findByObservationId: jest.fn(),
      insertOriginal: jest.fn(),
      applyCorrection: jest.fn(),
      findLatestVersionOf: jest.fn(),
      queryWindow: jest.fn(),
      findLineage: jest.fn(),
    } as unknown as jest.Mocked<ObservationsRepository>;

    stations = {
      findById: jest.fn(),
    } as unknown as jest.Mocked<StationsRepository>;

    service = new ObservationsService(repo, stations);
  });

  it('applies a new original observation', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId.mockResolvedValue(null);
    repo.insertOriginal.mockResolvedValue(makeRow({ seq: 10n }));

    const result = await service.ingest('station-cd-17', {
      observations: [original],
    });

    expect(result.applied).toBe(1);
    expect(result.results[0]?.outcome).toBe(IngestOutcome.APPLIED);
    expect(result.results[0]?.seq).toBe('10');
  });

  it('marks a re-sent observation id as duplicate (idempotent)', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId.mockResolvedValue(makeRow({ seq: 5n }));

    const result = await service.ingest('station-cd-17', {
      observations: [original],
    });

    expect(result.duplicates).toBe(1);
    expect(result.results[0]?.outcome).toBe(IngestOutcome.DUPLICATE);
    expect(repo.insertOriginal).not.toHaveBeenCalled();
  });

  it('rejects a correction referencing a missing target (dangling)', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId.mockResolvedValue(null);

    const result = await service.ingest('station-cd-17', {
      observations: [
        {
          ...original,
          observationId: 'o-999',
          correctsObservationId: 'o-does-not-exist',
        },
      ],
    });

    expect(result.rejected).toBe(1);
    expect(result.results[0]?.outcome).toBe(IngestOutcome.REJECTED);
  });

  it('classifies an already-superseded target as conflict', async () => {
    stations.findById.mockResolvedValue(station);
    // target exists (first lookup) ...
    repo.findByObservationId
      .mockResolvedValueOnce(null) // idempotency check for the new id
      .mockResolvedValueOnce(makeRow({ observationId: 'o-002' })); // target lookup
    repo.applyCorrection.mockRejectedValue(
      new CorrectionTargetUnavailableError('superseded'),
    );

    const result = await service.ingest('station-cd-17', {
      observations: [
        {
          ...original,
          observationId: 'o-003',
          correctsObservationId: 'o-002',
        },
      ],
    });

    expect(result.conflicts).toBe(1);
    expect(result.results[0]?.outcome).toBe(IngestOutcome.CONFLICT);
  });

  it('classifies a concurrent unique-violation correction as conflict', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeRow({ observationId: 'o-002' }));
    repo.applyCorrection.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    const result = await service.ingest('station-cd-17', {
      observations: [
        {
          ...original,
          observationId: 'o-003',
          correctsObservationId: 'o-002',
        },
      ],
    });

    expect(result.conflicts).toBe(1);
  });

  it('isolates a single failing record without aborting the batch', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId.mockResolvedValue(null);
    repo.insertOriginal
      .mockResolvedValueOnce(makeRow({ seq: 1n, observationId: 'o-001' }))
      .mockRejectedValueOnce(new Error('db blip'))
      .mockResolvedValueOnce(makeRow({ seq: 3n, observationId: 'o-003' }));

    const result = await service.ingest('station-cd-17', {
      observations: [
        { ...original, observationId: 'o-001' },
        { ...original, observationId: 'o-002' },
        { ...original, observationId: 'o-003' },
      ],
    });

    expect(result.received).toBe(3);
    expect(result.applied).toBe(2);
    expect(result.errors).toBe(1);
    expect(result.results[1]?.outcome).toBe(IngestOutcome.ERROR);
  });

  it('throws when the station does not exist', async () => {
    stations.findById.mockResolvedValue(null);
    await expect(
      service.ingest('nope', { observations: [original] }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
