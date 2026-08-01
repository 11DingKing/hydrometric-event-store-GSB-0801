import { ApiProperty } from '@nestjs/swagger';
import { ObservationResponseDto } from './observation-response.dto';

export class ObservationPageResponseDto {
  @ApiProperty({ description: '观测数据（默认仅最新有效版本；includeHistory=true 时含历史版本）', type: [ObservationResponseDto] })
  items!: ObservationResponseDto[];

  @ApiProperty({ description: '下一页断点 token；无更多数据时为 null', nullable: true })
  nextCursor!: string | null;

  @ApiProperty({ description: '是否还有更多数据' })
  hasMore!: boolean;
}

export class ObservationHistoryResponseDto {
  @ApiProperty({ description: '校正链根版本观测业务 ID' })
  rootObservationId!: string;

  @ApiProperty({ description: '链长（版本数）' })
  count!: number;

  @ApiProperty({ description: '从旧到新排列的全部版本', type: [ObservationResponseDto] })
  versions!: ObservationResponseDto[];
}
