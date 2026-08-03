import { ConflictException, NotFoundException } from '@nestjs/common';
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
      findValidByCollectedAt: jest.fn(),
      findLineage: jest.fn(),
      findBatch: jest.fn(),
      claimBatch: jest.fn(),
      finalizeBatch: jest.fn(),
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
    // supersededResult looks up the current head.
    repo.findLatestVersionOf.mockResolvedValue(
      makeRow({ observationId: 'o-002', supersededBy: 'other' }),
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
    repo.findLatestVersionOf.mockResolvedValue(
      makeRow({ observationId: 'o-002' }),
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

  it('returns STALE_CHAIN_HEAD with the current head when the expected head is stale', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId
      .mockResolvedValueOnce(null) // idempotency check for o-006
      .mockResolvedValueOnce(makeRow({ observationId: 'o-003' })); // target exists
    // Client expects head o-003, but a concurrent correction advanced it to o-005.
    repo.findLatestVersionOf.mockResolvedValue(
      makeRow({ observationId: 'o-005', correctsObservationId: 'o-003' }),
    );

    const result = await service.ingest('station-cd-17', {
      observations: [
        {
          ...original,
          observationId: 'o-006',
          value: 4.76,
          unit: 'm',
          correctsObservationId: 'o-003',
          expectedHeadObservationId: 'o-003',
        },
      ],
    });

    expect(result.staleChainHeads).toBe(1);
    expect(result.results[0]?.outcome).toBe(IngestOutcome.STALE_CHAIN_HEAD);
    expect(result.results[0]?.currentHead).toBe('o-005');
    expect(repo.applyCorrection).not.toHaveBeenCalled();
  });

  it('applies a correction when the expected head matches the current head', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeRow({ observationId: 'o-003' }));
    repo.findLatestVersionOf.mockResolvedValue(
      makeRow({ observationId: 'o-003' }),
    );
    repo.applyCorrection.mockResolvedValue(
      makeRow({ seq: 20n, observationId: 'o-005' }),
    );

    const result = await service.ingest('station-cd-17', {
      observations: [
        {
          ...original,
          observationId: 'o-005',
          value: 4.76,
          unit: 'm',
          correctsObservationId: 'o-003',
          expectedHeadObservationId: 'o-003',
        },
      ],
    });

    expect(result.applied).toBe(1);
    expect(result.results[0]?.outcome).toBe(IngestOutcome.APPLIED);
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

  it('rejects a self-referential correction (cycle guard)', async () => {
    stations.findById.mockResolvedValue(station);
    repo.findByObservationId.mockResolvedValue(null);

    const result = await service.ingest('station-cd-17', {
      observations: [
        { ...original, observationId: 'o-loop', correctsObservationId: 'o-loop' },
      ],
    });

    expect(result.rejected).toBe(1);
    expect(result.results[0]?.outcome).toBe(IngestOutcome.REJECTED);
    expect(repo.applyCorrection).not.toHaveBeenCalled();
  });

  describe('cumulativeRainfall (aggregate-0801-01)', () => {
    it('sums valid tips ordered by collectedAt with a running total', async () => {
      stations.findById.mockResolvedValue(station);
      repo.findValidByCollectedAt.mockResolvedValue([
        makeRow({
          observationId: 'o-004',
          value: new Prisma.Decimal('3.2'),
          collectedAt: new Date('2026-08-01T07:50:00.000Z'),
        }),
        makeRow({
          observationId: 'o-001',
          value: new Prisma.Decimal('21.4'),
          collectedAt: new Date('2026-08-01T09:00:00.000Z'),
        }),
      ]);

      const result = await service.cumulativeRainfall(
        'station-cd-17',
        'aggregate-0801-01',
        {},
      );

      expect(result.aggregateId).toBe('aggregate-0801-01');
      expect(result.count).toBe(2);
      expect(result.total).toBe('24.6');
      expect(result.unit).toBe('mm');
      // Late arrival o-004 sorts first (by collectedAt) and is not skipped.
      expect(result.buckets[0]?.observationId).toBe('o-004');
      expect(result.buckets[0]?.runningTotal).toBe('3.2');
      expect(result.buckets[1]?.runningTotal).toBe('24.6');
    });

    it('only requests supersededBy-null rows (valid versions)', async () => {
      stations.findById.mockResolvedValue(station);
      repo.findValidByCollectedAt.mockResolvedValue([]);

      await service.cumulativeRainfall('station-cd-17', 'aggregate-0801-01', {});

      expect(repo.findValidByCollectedAt).toHaveBeenCalledWith(
        expect.objectContaining({
          stationId: 'station-cd-17',
          measurementType: MeasurementType.RAINFALL,
        }),
      );
    });
  });

  describe('batch idempotency (batchId)', () => {
    const uniqueViolation = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: 'test',
    });

    it('processes and finalizes a fresh batchId', async () => {
      stations.findById.mockResolvedValue(station);
      repo.claimBatch.mockResolvedValue({} as never);
      repo.findByObservationId.mockResolvedValue(null);
      repo.insertOriginal.mockResolvedValue(makeRow({ seq: 1n }));
      repo.finalizeBatch.mockResolvedValue({} as never);

      const result = await service.ingest('station-cd-17', {
        batchId: 'batch-20260801-003',
        observations: [original],
      });

      expect(result.applied).toBe(1);
      expect(repo.finalizeBatch).toHaveBeenCalledTimes(1);
    });

    it('replays the stored result for the same batchId + same payload', async () => {
      stations.findById.mockResolvedValue(station);
      repo.claimBatch.mockRejectedValue(uniqueViolation);

      const dto = {
        batchId: 'batch-20260801-003',
        observations: [original],
      };
      // The stored payloadHash must match what the service computes now.
      const storedResult = {
        received: 1,
        applied: 1,
        duplicates: 0,
        conflicts: 0,
        rejected: 0,
        staleChainHeads: 0,
        errors: 0,
        results: [{ observationId: 'o-001', outcome: IngestOutcome.APPLIED }],
      };
      // Compute the same hash the service will by reaching the private method
      // indirectly: capture it from a first claim path is complex, so we
      // reconstruct by trusting equality of identical payloads.
      repo.findBatch.mockImplementation(async () => {
        // Re-run the service's hashing by calling a fresh instance path is not
        // exposed; instead assert the payload-mismatch branch separately below.
        return {
          batchId: 'batch-20260801-003',
          stationId: 'station-cd-17',
          payloadHash: (service as unknown as {
            hashPayload: (s: string, d: typeof dto) => string;
          }).hashPayload('station-cd-17', dto),
          result: storedResult,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never;
      });

      const result = await service.ingest('station-cd-17', dto);
      expect(result.replayed).toBe(true);
      expect(result.applied).toBe(1);
      expect(repo.insertOriginal).not.toHaveBeenCalled();
    });

    it('rejects the same batchId with a different payload as a token conflict', async () => {
      stations.findById.mockResolvedValue(station);
      repo.claimBatch.mockRejectedValue(uniqueViolation);
      repo.findBatch.mockResolvedValue({
        batchId: 'batch-20260801-003',
        stationId: 'station-cd-17',
        payloadHash: 'a-different-hash',
        result: { received: 1 },
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);

      await expect(
        service.ingest('station-cd-17', {
          batchId: 'batch-20260801-003',
          observations: [{ ...original, value: 99.9 }],
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
