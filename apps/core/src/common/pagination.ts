/**
 * Opaque cursor helpers for keyset (not offset) pagination. Encodes a
 * small keyset (e.g. { tradedAt, id }) as base64 JSON. Callers must treat
 * the string as opaque — we reserve the right to change its internal
 * shape without that being a breaking API change.
 */

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

export function encodeCursor(keyset: object): string {
  return Buffer.from(JSON.stringify(keyset), "utf8").toString("base64url");
}

export function decodeCursor<T extends object>(cursor: string): T {
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as T;
  } catch {
    throw new Error("Invalid pagination cursor");
  }
}

export function clampLimit(limit?: number): number {
  if (!limit || Number.isNaN(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT);
}
