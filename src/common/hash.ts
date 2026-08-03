import { createHash } from "node:crypto";

type CanonicalValue =
  | string
  | number
  | boolean
  | null
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

function sortKeys(value: unknown): CanonicalValue {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeys(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: { [key: string]: CanonicalValue } = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortKeys(record[key]);
    }
    return sorted;
  }
  return value as CanonicalValue;
}

export function canonicalPayloadHash(payload: unknown): string {
  const canonical = sortKeys(payload);
  const json = JSON.stringify(canonical);
  return createHash("sha256").update(json).digest("hex");
}
