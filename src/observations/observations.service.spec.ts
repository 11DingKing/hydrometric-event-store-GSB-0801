import { NotFoundException } from '@nestjs/common';
import { ObservationType } from '@prisma/client';
import { StationsRepository } from '../stations/stations.repository';
import { IngestBatchDto, ObservationTypeInput } from './dto/ingest-batch.dto';
import { ObservationsRepository, RepoIngestOutcome } from './observations.repository';
import { ObservationsService } from './observations.service';

function makeBatch(overrides: Partial<IngestBatchDto> = {}): IngestBatchDto {
  return {
    batchId: 'batch-1',
    items: [
      {
        observationId: 'o-001',
        type: ObservationTypeInput.RAINFALL,
        value: 21.4,
        unit: 'mm',
        collectedAt: '2026-08-01T08:00:00.000Z',
        receivedAt: '2026-08-01T08:05:00.000Z',
      },
    ],
    ...overrides,
  };
}

describe('ObservationsService (unit, repository mocked)', () => {
  let stationsFindById: jest.Mock;
  let registerBatch: jest.Mock;
  let ingestOne: jest.Mock;
  let service: ObservationsService;

  beforeEach(() => {
    stationsFindById = jest
      .fn()
      .mockResolvedValue({ id: 'station-cd-17', name: 's', createdAt: '2026-08-01T00:00:00.000Z' });
    registerBatch = jest.fn().mockResolvedValue(false);
    ingestOne = jest.fn();
    const stationsRepo = { findById: stationsFindById } as unknown as StationsRepository;
    const observationsRepo = { registerBatch, ingestOne } as unknown as ObservationsRepository;
    service = new ObservationsService(observationsRepo, stationsRepo);
  });

  it('rejects the whole request when the station does not exist', async () => {
    stationsFindById.mockResolvedValue(null);
    await expect(service.ingestBatch('ghost', makeBatch())).rejects.toThrow(NotFoundException);
    expect(ingestOne).not.toHaveBeenCalled();
  });

  it('rejects rainfall items with a non-mm unit without touching the repository', async () => {
    const batch = makeBatch();
    (batch.items[0] as { unit: string }).unit = 'm';
    const res = await service.ingestBatch('station-cd-17', batch);
    expect(res.results[0]?.status).toBe('rejected');
    expect(res.results[0]?.code).toBe('VALIDATION_FAILED');
    expect(ingestOne).not.toHaveBeenCalled();
  });

  it('maps repository outcomes to per-item results and counts', async () => {
    const outcome: RepoIngestOutcome = {
      status: 'created',
      record: {
        seq: '1',
        stationId: 'station-cd-17',
        observationId: 'o-001',
        chainRootObservationId: 'o-001',
        type: ObservationType.RAINFALL,
        value: 21.4,
        unit: 'mm',
        collectedAt: '2026-08-01T08:00:00.000Z',
        receivedAt: '2026-08-01T08:05:00.000Z',
        supersedesObservationId: null,
      },
    };
    ingestOne.mockResolvedValue(outcome);
    const res = await service.ingestBatch('station-cd-17', makeBatch());
    expect(res.counts).toEqual({ created: 1, corrected: 0, duplicate: 0, rejected: 0 });
    expect(res.results[0]?.status).toBe('created');
    expect(res.replay).toBe(false);
  });

  it('marks replay=true when the batchId token was already registered', async () => {
    registerBatch.mockResolvedValue(true);
    ingestOne.mockResolvedValue({
      status: 'rejected',
      code: 'BROKEN_CHAIN_REFERENCE',
      message: 'x',
    } satisfies RepoIngestOutcome);
    const res = await service.ingestBatch('station-cd-17', makeBatch());
    expect(res.replay).toBe(true);
    expect(res.results[0]?.code).toBe('BROKEN_CHAIN_REFERENCE');
  });

  it('turns an unexpected repository error into a per-item INTERNAL rejection and continues the batch', async () => {
    const batch = makeBatch();
    batch.items = [batch.items[0]!, { ...batch.items[0]!, observationId: 'o-002' }];
    ingestOne.mockRejectedValueOnce(new Error('connection reset')).mockResolvedValueOnce({
      status: 'rejected',
      code: 'BROKEN_CHAIN_REFERENCE',
      message: 'x',
    } satisfies RepoIngestOutcome);
    const res = await service.ingestBatch('station-cd-17', batch);
    expect(res.processed).toBe(2);
    expect(res.results[0]?.status).toBe('rejected');
    expect(res.results[0]?.code).toBe('INTERNAL');
    expect(res.results[1]?.code).toBe('BROKEN_CHAIN_REFERENCE');
  });
});
