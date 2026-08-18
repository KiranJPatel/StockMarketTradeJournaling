/** Parses a small subset of TTL strings ("15m", "30d", "1h") into
 * milliseconds. Deliberately narrow — this is a config-parsing helper for
 * our own env vars, not a general-purpose duration library. */
export function ttlToMs(ttl: string): number {
  const match = /^(\d+)([smhd])$/.exec(ttl);
  if (!match) {
    throw new Error(`Invalid TTL string: "${ttl}" (expected e.g. "15m", "30d")`);
  }
  const value = Number(match[1]);
  const unitMs: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return value * unitMs[match[2]];
}
