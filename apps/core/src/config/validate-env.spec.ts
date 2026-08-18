import { validateEnv } from "./validate-env";

function validConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
    JWT_ACCESS_SECRET: "access-secret-value",
    JWT_REFRESH_SECRET: "refresh-secret-value",
    JWT_ACCESS_TTL: "15m",
    JWT_REFRESH_TTL: "30d",
    ...overrides,
  };
}

describe("validateEnv", () => {
  it("passes through a fully valid config unchanged", () => {
    const config = validConfig();
    expect(validateEnv(config)).toBe(config);
  });

  it("throws when DATABASE_URL is missing", () => {
    const config = validConfig({ DATABASE_URL: undefined });
    expect(() => validateEnv(config)).toThrow(/DATABASE_URL is required/);
  });

  it("throws when DATABASE_URL is an empty string", () => {
    const config = validConfig({ DATABASE_URL: "" });
    expect(() => validateEnv(config)).toThrow(/DATABASE_URL is required/);
  });

  it("throws when DATABASE_URL is only whitespace", () => {
    const config = validConfig({ DATABASE_URL: "   " });
    expect(() => validateEnv(config)).toThrow(/DATABASE_URL is required/);
  });

  it("throws when JWT_ACCESS_SECRET is missing", () => {
    const config = validConfig({ JWT_ACCESS_SECRET: undefined });
    expect(() => validateEnv(config)).toThrow(/JWT_ACCESS_SECRET is required/);
  });

  it("throws when JWT_REFRESH_SECRET is missing", () => {
    const config = validConfig({ JWT_REFRESH_SECRET: undefined });
    expect(() => validateEnv(config)).toThrow(/JWT_REFRESH_SECRET is required/);
  });

  it("reports ALL missing required vars in one error, not just the first", () => {
    const config = validConfig({ DATABASE_URL: undefined, JWT_ACCESS_SECRET: undefined });
    try {
      validateEnv(config);
      fail("expected validateEnv to throw");
    } catch (error) {
      expect((error as Error).message).toMatch(/DATABASE_URL is required/);
      expect((error as Error).message).toMatch(/JWT_ACCESS_SECRET is required/);
    }
  });

  it("throws when JWT_ACCESS_SECRET and JWT_REFRESH_SECRET are the same value", () => {
    const config = validConfig({ JWT_ACCESS_SECRET: "same-value", JWT_REFRESH_SECRET: "same-value" });
    expect(() => validateEnv(config)).toThrow(/must be different values/);
  });

  it("does not flag the same-secret check when either secret is missing — that error takes precedence", () => {
    const config = validConfig({ JWT_ACCESS_SECRET: undefined, JWT_REFRESH_SECRET: undefined });
    try {
      validateEnv(config);
      fail("expected validateEnv to throw");
    } catch (error) {
      expect((error as Error).message).not.toMatch(/must be different values/);
    }
  });

  it("throws on a malformed JWT_ACCESS_TTL", () => {
    const config = validConfig({ JWT_ACCESS_TTL: "not-a-duration" });
    expect(() => validateEnv(config)).toThrow(/JWT_ACCESS_TTL.*not a valid TTL/);
  });

  it("throws on a malformed JWT_REFRESH_TTL", () => {
    const config = validConfig({ JWT_REFRESH_TTL: "3 days" });
    expect(() => validateEnv(config)).toThrow(/JWT_REFRESH_TTL.*not a valid TTL/);
  });

  it("does not require JWT_ACCESS_TTL/JWT_REFRESH_TTL to be set at all — IdentityService falls back to defaults", () => {
    const config = validConfig({ JWT_ACCESS_TTL: undefined, JWT_REFRESH_TTL: undefined });
    expect(() => validateEnv(config)).not.toThrow();
  });

  it("does not require broker credentials, SMTP, VAPID, or S3 config — those are optional/lazily validated", () => {
    // Deliberately NOT setting ZERODHA_API_KEY, SMTP_HOST, VAPID_PUBLIC_KEY,
    // S3_BUCKET, etc. — see validateEnv's own doc comment for why.
    const config = validConfig();
    expect(() => validateEnv(config)).not.toThrow();
  });
});
