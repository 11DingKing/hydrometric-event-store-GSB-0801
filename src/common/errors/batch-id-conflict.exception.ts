import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Thrown when a batch request reuses a batchId that was already processed with
 * a different payload. The original result cannot be replayed safely, so the
 * client must choose a new batchId.
 */
export class BatchIdConflictException extends HttpException {
  constructor(batchId: string) {
    super(
      {
        error: 'BATCH_ID_CONFLICT',
        message: `Batch '${batchId}' was already processed with a different payload.`,
      },
      HttpStatus.CONFLICT,
    );
  }
}
