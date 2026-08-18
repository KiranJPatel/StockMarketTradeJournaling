import { ttlToMs } from "../common/ttl";

/**
 * Wired into `ConfigModule.forRoot({ validate })` in app.module.ts — runs
 * once, synchronously, during `NestFactory.create()`, before the app
 * starts accepting any requests.
 *
 * Only checks what's TRULY required for the app to function at all.
 * Everything else (broker credentials, SMTP, VAPID, Telegram, S3) is
 * either validated lazily where it's actually used (broker credentials
 * — see BrokerService.buildCredentials, intentionally NOT required at
 * boot so a deployment doesn't need all five brokers' credentials just
 * to start) or degrades gracefully when absent (SMTP — see
 * buildEmailChannel returning null rather than throwing). Mixing "fail
 * fast" validation into things that are supposed to be optional would
 * make deploys brittle for no real safety benefit.
 *
 * `LOCAL_KMS_MASTER_KEY` / `AWS_REGION` are deliberately NOT re-checked
 * here — `kmsProviderFactory` (broker/crypto/kms.providers.ts) already
 * throws a clear, actionable error for those, and because it's a
 * regular Nest provider (not lazily resolved), that throw already
 * happens during the same `NestFactory.create()` call this function
 * runs in. Duplicating that check here would just produce two
 * confusingly-different error messages for the same root cause.
 */
export function validateEnv(config: Record<string, unknown>): Record<string, unknown> {
  const errors: string[] = [];

  requireNonEmpty(config, "DATABASE_URL", errors);
  requireNonEmpty(config, "JWT_ACCESS_SECRET", errors);
  requireNonEmpty(config, "JWT_REFRESH_SECRET", errors);

  if (config.JWT_ACCESS_SECRET && config.JWT_ACCESS_SECRET === config.JWT_REFRESH_SECRET) {
    // Not a hard security requirement (both are HMAC secrets, neither
    // derivable from the other), but sharing one secret between access
    // and refresh tokens means a leaked access token's signature could
    // be replayed as a "valid" refresh token if the two code paths ever
    // drifted to trust the same secret for both — cheap to catch here,
    // expensive to debug if it ever mattered.
    errors.push("JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different values.");
  }

  for (const key of ["JWT_ACCESS_TTL", "JWT_REFRESH_TTL"] as const) {
    const value = config[key];
    if (typeof value === "string" && value.length > 0) {
      try {
        ttlToMs(value);
      } catch {
        errors.push(`${key}="${value}" is not a valid TTL (expected e.g. "15m", "30d").`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n` + errors.map((e) => `  - ${e}`).join("\n"),
    );
  }

  return config;
}

function requireNonEmpty(config: Record<string, unknown>, key: string, errors: string[]): void {
  const value = config[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`${key} is required but was not set.`);
  }
}
