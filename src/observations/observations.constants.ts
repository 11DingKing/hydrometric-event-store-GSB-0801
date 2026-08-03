export const WriteItemStatus = {
  Created: "created",
  Duplicate: "duplicate",
  Corrected: "corrected",
  StaleChainHead: "stale_chain_head",
  BrokenChain: "broken_chain",
  Error: "error",
} as const;

export type WriteItemStatus =
  (typeof WriteItemStatus)[keyof typeof WriteItemStatus];

export const BatchIdConflictCode = "BATCH_ID_CONFLICT";
