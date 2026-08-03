// 已注册的命名聚合查询。aggregateId 即公开标识符。
export interface AggregateDefinition {
  aggregateId: string;
  kind: 'cumulative_rainfall';
  description: string;
}

export const AGGREGATE_DEFINITIONS: Readonly<Record<string, AggregateDefinition>> = {
  'aggregate-0801-01': {
    aggregateId: 'aggregate-0801-01',
    kind: 'cumulative_rainfall',
    description: '按采集时间（collectedAt）累计的雨量序列与总量；仅使用各链有效版本',
  },
};

export function findAggregateDefinition(aggregateId: string): AggregateDefinition | null {
  return AGGREGATE_DEFINITIONS[aggregateId] ?? null;
}
