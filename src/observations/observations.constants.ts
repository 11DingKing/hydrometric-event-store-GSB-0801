export const WriteItemStatus = {
  Created: 'created',
  Duplicate: 'duplicate',
  Corrected: 'corrected',
  Conflict: 'conflict',
  BrokenChain: 'broken_chain',
  Error: 'error',
} as const;

export type WriteItemStatus = (typeof WriteItemStatus)[keyof typeof WriteItemStatus];
