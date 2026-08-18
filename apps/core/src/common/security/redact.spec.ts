import { redactSensitiveFields } from "./redact";

describe("redactSensitiveFields", () => {
  it("redacts a top-level sensitive field", () => {
    const result = redactSensitiveFields({ id: "1", accessToken: "secret-value" });
    expect(result).toEqual({ id: "1", accessToken: "[REDACTED]" });
  });

  it("redacts every field name variant used across broker_connections", () => {
    const input = {
      id: "conn-1",
      encryptedAccessToken: "buf1",
      accessTokenIv: "buf2",
      accessTokenAuthTag: "buf3",
      encryptedRefreshToken: "buf4",
      wrappedDataKey: "buf5",
      kmsKeyId: "arn:aws:kms:...",
      externalUserId: "AB1234", // NOT sensitive — should survive
      status: "ACTIVE", // NOT sensitive
    };
    const result = redactSensitiveFields(input) as Record<string, unknown>;

    expect(result.encryptedAccessToken).toBe("[REDACTED]");
    expect(result.accessTokenIv).toBe("[REDACTED]");
    expect(result.accessTokenAuthTag).toBe("[REDACTED]");
    expect(result.encryptedRefreshToken).toBe("[REDACTED]");
    expect(result.wrappedDataKey).toBe("[REDACTED]");
    expect(result.kmsKeyId).toBe("[REDACTED]");
    expect(result.externalUserId).toBe("AB1234");
    expect(result.status).toBe("ACTIVE");
  });

  it("redacts fields nested arbitrarily deep", () => {
    const input = { a: { b: { c: [{ accessToken: "secret" }] } } };
    const result = redactSensitiveFields(input) as any;
    expect(result.a.b.c[0].accessToken).toBe("[REDACTED]");
  });

  it("redacts within a CursorPage-shaped list response", () => {
    const input = {
      data: [
        { id: "1", passwordHash: "h1" },
        { id: "2", passwordHash: "h2" },
      ],
      pageInfo: { hasMore: false, nextCursor: null },
    };
    const result = redactSensitiveFields(input) as any;
    expect(result.data[0].passwordHash).toBe("[REDACTED]");
    expect(result.data[1].passwordHash).toBe("[REDACTED]");
    expect(result.pageInfo).toEqual({ hasMore: false, nextCursor: null });
  });

  it("matches case-insensitively", () => {
    const result = redactSensitiveFields({ ACCESSTOKEN: "x", AccessToken: "y" }) as any;
    expect(result.ACCESSTOKEN).toBe("[REDACTED]");
    expect(result.AccessToken).toBe("[REDACTED]");
  });

  it("does not mutate the input object", () => {
    const input = { accessToken: "secret" };
    redactSensitiveFields(input);
    expect(input.accessToken).toBe("secret");
  });

  it("passes through primitives, null, and non-sensitive structures untouched", () => {
    expect(redactSensitiveFields(null)).toBeNull();
    expect(redactSensitiveFields(42)).toBe(42);
    expect(redactSensitiveFields("hello")).toBe("hello");
    expect(redactSensitiveFields({ id: "1", name: "trade" })).toEqual({ id: "1", name: "trade" });
  });

  it("leaves Buffer and Date values intact rather than walking their internals", () => {
    const date = new Date("2026-01-01");
    const buf = Buffer.from("not actually sensitive here");
    const result = redactSensitiveFields({ createdAt: date, payload: buf }) as any;
    expect(result.createdAt).toBe(date);
    expect(result.payload).toBe(buf);
  });

  it("redacts emailVerificationTokenHash — a hash, but one that lets someone else complete a pending email verification if leaked", () => {
    const result = redactSensitiveFields({
      id: "user-1",
      emailVerificationTokenHash: "abc123",
    }) as any;
    expect(result.emailVerificationTokenHash).toBe("[REDACTED]");
  });

  it("does NOT redact tokenVersion — it's a revocation counter, not a secret, and is genuinely useful to see (e.g. in admin tooling)", () => {
    const result = redactSensitiveFields({ id: "user-1", tokenVersion: 3 }) as any;
    expect(result.tokenVersion).toBe(3);
  });
});
