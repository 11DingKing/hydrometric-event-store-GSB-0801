import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, Length } from 'class-validator';

export class AggregateRainfallQueryDto {
  @ApiPropertyOptional({ description: 'Inclusive lower bound of the original collectedAt window' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'Inclusive upper bound of the original collectedAt window' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({
    example: 'aggregate-0801-01',
    description: 'Client-supplied aggregate query id, echoed back in the response for correlation/idempotency',
  })
  @IsOptional()
  @IsString()
  @Length(1, 128)
  aggregateId?: string;
}
