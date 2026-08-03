import { HttpException, HttpStatus } from '@nestjs/common';
import { ObservationDto } from '../../observation/dto/observation-response.dto';

/**
 * Thrown when a correction carries expectedHeadObservationId but the current
 * chain head has already advanced (optimistic concurrency failure). The body
 * includes the machine-readable error code, the winning observation id, and
 * the full current chain head so the client can rebase its correction onto
 * the new head and retry.
 */
export class StaleChainHeadException extends HttpException {
  constructor(currentHead: ObservationDto) {
    super(
      {
        error: 'STALE_CHAIN_HEAD',
        message:
          'The expected chain head is no longer current; another correction advanced the chain first.',
        winnerObservationId: currentHead.obsId,
        currentHead,
      },
      HttpStatus.CONFLICT,
    );
  }
}
