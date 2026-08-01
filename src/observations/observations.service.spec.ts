import { ConflictException, NotFoundException } from '@nestjs/common';
import { ObservationType } from '@prisma/client';
import { StationsRepository } from '../stations/stations.repository';
import { hashIngestItems } from './batch-hash';
import { IngestBatchDto, IngestObservationItemDto, ObservationTypeInput } from './dto/ingest-batch.dto';
import { IngestItemResultDto } from './dto/responses.dto';
import { ObservationsRepository, RepoIngestOutcome, StoredBatch } from './observations.repository';
import { ObservationsService } from './observations.service';

function makeItem(overrides: Partial<IngestObservationItemDto> = {}): IngestObservationItemDto {
  return {
    observationId: 'o-001',
    type: ObservationTypeInput.RAINFALL,
    value: 21.4,
    unit: 'mm',
    collectedAt: '2026-08-01T08:00:00.000Z',
    receivedAt: '2026-08-01T08:05:00.000Z',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<IngestBatchDto> = {}): IngestBatchDto {
  return { batchId: 'batch-1', items: [makeItem()], ...overrides };
}

const CREATED_OUTCOME: RepoIngestOutcome = {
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

describe('ObservationsService (unit, repository mocked)', () => {
  let stationsFindById: jest.Mock;
  let findBatch: jest.Mock;
  let storeBatch: jest.Mock;
  let ingestOne: jest.Mock;
  let service: ObservationsService;

  beforeEach(() => {
    stationsFindById = jest
      .fn()
      .mockResolvedValue({ id: 'station-cd-17', name: 's', createdAt: '2026-08-01T00:00:00.000Z' });
    findBatch = jest.fn().mockResolvedValue(null);
    storeBatch = jest.fn().mockResolvedValue(true);
    ingestOne = jest.fn().mockResolvedValue(CREATED_OUTCOME);
    const stationsRepo = { findById: stationsFindById } as unknown as StationsRepository;
    const observationsRepo = { findBatch, storeBatch, ingestOne } as unknown as ObservationsRepository;
    service = new ObservationsService(observationsRepo, stationsRepo);
  });

  it('rejects the whole request when the station does not exist', async () => {
    stationsFindById.mockResolvedValue(null);
    await expect(service.ingestBatch('ghost', makeBatch())).rejects.toThrow(NotFoundException);
    expect(ingestOne).not.toHaveBeenCalled();
  });

  it('rejects rainfall items with a non-mm unit without touching the repository', async () => {
    const res = await service.ingestBatch('station-cd-17', makeBatch({ items: [makeItem({ unit: 'm' })] }));
    expect(res.results[0]?.status).toBe('rejected');
    expect(res.results[0]?.code).toBe('VALIDATION_FAILED');
    expect(ingestOne).not.toHaveBeenCalled();
  });

  it('rejects expectedHeadObservationId without supersedesObservationId', async () => {
    const res = await service.ingestBatch(
      'station-cd-17',
      makeBatch({ items: [makeItem({ expectedHeadObservationId: 'o-000' })] }),
    );
    expect(res.results[0]?.code).toBe('VALIDATION_FAILED');
    expect(ingestOne).not.toHaveBeenCalled();
  });

  it('maps repository outcomes to per-item results and counts; stores batch results', async () => {
    const res = await service.ingestBatch('station-cd-17', makeBatch());
    expect(res.counts).toEqual({ created: 1, corrected: 0, duplicate: 0, rejected: 0 });
    expect(res.replay).toBe(false);
    expect(storeBatch).toHaveBeenCalledWith(
      'station-cd-17',
      'batch-1',
      1,
      hashIngestItems(makeBatch().items),
      res.results,
    );
  });

  it('propagates STALE_CHAIN_HEAD with the current head from the repository', async () => {
    const stale: RepoIngestOutcome = {
      status: 'rejected',
      code: 'STALE_CHAIN_HEAD',
      message: 'stale',
      currentHeadObservationId: 'o-005',
    };
    ingestOne.mockResolvedValue(stale);
    const res = await service.ingestBatch('station-cd-17', makeBatch());
    expect(res.results[0]?.code).toBe('STALE_CHAIN_HEAD');
    expect(res.results[0]?.currentHeadObservationId).toBe('o-005');
  });

  it('replays stored per-item results when the same batchId arrives with the identical payload', async () => {
    const storedResults: IngestItemResultDto[] = [
      {
        observationId: 'o-001',
        status: 'created',
        code: null,
        message: null,
        currentHeadObservationId: null,
        record: null,
      },
    ];
    const stored: StoredBatch = {
      stationId: 'station-cd-17',
      batchId: 'batch-1',
      itemCount: 1,
      requestHash: hashIngestItems(makeBatch().items),
      results: storedResults,
      acceptedAt: '2026-08-01T09:00:00.000Z',
    };
    findBatch.mockResolvedValue(stored);
    const res = await service.ingestBatch('station-cd-17', makeBatch());
    expect(res.replay).toBe(true);
    expect(res.results).toEqual(storedResults);
    expect(ingestOne).not.toHaveBeenCalled(); // 回放不重新处理
  });

  it('throws 409 BATCH_TOKEN_CONFLICT when the same batchId arrives with a different payload', async () => {
    const stored: StoredBatch = {
      stationId: 'station-cd-17',
      batchId: 'batch-1',
      itemCount: 1,
      requestHash: hashIngestItems([makeItem({ value: 99 })]),
      results: [],
      acceptedAt: '2026-08-01T09:00:00.000Z',
    };
    findBatch.mockResolvedValue(stored);
    await expect(service.ingestBatch('station-cd-17', makeBatch())).rejects.toThrow(
      ConflictException,
    );
    expect(ingestOne).not.toHaveBeenCalled();
  });

  it('when a concurrent same-token request wins the registration race, replays the winner results', async () => {
    storeBatch.mockResolvedValue(false);
    const winnerResults: IngestItemResultDto[] = [
      {
        observationId: 'o-001',
        status: 'created',
        code: null,
        message: null,
        currentHeadObservationId: null,
        record: null,
      },
    ];
    findBatch
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        stationId: 'station-cd-17',
        batchId: 'batch-1',
        itemCount: 1,
        requestHash: hashIngestItems(makeBatch().items),
        results: winnerResults,
        acceptedAt: '2026-08-01T09:00:00.000Z',
      } satisfies StoredBatch);
    const res = await service.ingestBatch('station-cd-17', makeBatch());
    expect(res.replay).toBe(true);
    expect(res.results).toEqual(winnerResults);
  });

  it('turns an unexpected repository error into a per-item INTERNAL rejection and continues the batch', async () => {
    const batch = makeBatch({ items: [makeItem(), makeItem({ observationId: 'o-002' })] });
    ingestOne.mockRejectedValueOnce(new Error('connection reset')).mockResolvedValueOnce({
      status: 'rejected',
      code: 'BROKEN_CHAIN_REFERENCE',
      message: 'x',
      currentHeadObservationId: null,
    } satisfies RepoIngestOutcome);
    const res = await service.ingestBatch('station-cd-17', batch);
    expect(res.processed).toBe(2);
    expect(res.results[0]?.code).toBe('INTERNAL');
    expect(res.results[1]?.code).toBe('BROKEN_CHAIN_REFERENCE');
  });
});

describe('hashIngestItems', () => {
  it('is stable for identical payloads and changes with any item field', () => {
    const a = hashIngestItems([makeItem()]);
    const b = hashIngestItems([makeItem()]);
    expect(a).toBe(b);
    expect(hashIngestItems([makeItem({ value: 21.5 })])).not.toBe(a);
    expect(hashIngestItems([makeItem({ supersedesObservationId: 'o-000' })])).not.toBe(a);
    expect(hashIngestItems([makeItem({ expectedHeadObservationId: 'o-000' })])).not.toBe(a);
    expect(hashIngestItems([makeItem(), makeItem({ observationId: 'o-002' })])).not.toBe(a);
  });
});
