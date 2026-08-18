/**
 * Field NAMES (not values) that must never appear in an HTTP response
 * body, matched case-insensitively as a substring — "encryptedAccessToken",
 * "accessTokenIv", "wrappedDataKey" etc. all match "token"/"key" and get
 * redacted, which is intentionally broad. This is defense-in-depth: the
 * services in this app should never select() these columns into a
 * response DTO in the first place, but a future refactor that
 * accidentally does (e.g. `return prisma.brokerConnection.findMany()`
 * with no field selection) is exactly the mistake this exists to catch
 * before it reaches a client.
 */
const DENYLIST_SUBSTRINGS = [
  "password",
  "passwordhash",
  "accesstoken",
  "refreshtoken",
  "totpsecret",
  "recoverycode",
  "encrypted",
  "wrappeddatakey",
  "authtag",
  "checksum",
  "apisecret",
  "kmskeyid",
  // Added alongside email verification (see IdentityService) — a hash,
  // not a plaintext secret, but the same "never has a reason to leave
  // the server" reasoning as everything else on this list applies:
  // `hashVerificationToken` reuses this same hash to look up a user in
  // `verifyEmail`, so leaking it would let someone else complete that
  // user's pending verification. Deliberately "verificationtoken"
  // rather than a bare "token" substring — a bare "token" would also
  // catch User.tokenVersion, which isn't sensitive (just a revocation
  // counter) and is genuinely useful to see in, say, an admin tool.
  "verificationtoken",
] as const;

const REDACTED = "[REDACTED]";

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return DENYLIST_SUBSTRINGS.some((substring) => lower.includes(substring));
}

/**
 * Deep-clones `value`, replacing any object property whose key matches
 * the denylist with the literal string "[REDACTED]". Recurses into
 * nested objects and arrays (including inside CursorPage's `data` array,
 * Buffers serialized as {type:"Buffer",data:[...]}, etc.). Does not
 * mutate the input.
 */
export function redactSensitiveFields<T>(value: T): T {
  return redact(value) as T;
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redact);
  }

  if (value !== null && typeof value === "object") {
    // Buffers (e.g. accidentally-serialized ciphertext) and Dates
    // shouldn't be walked key-by-key as plain objects.
    if (Buffer.isBuffer(value) || value instanceof Date) {
      return value;
    }

    const output: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      output[key] = isSensitiveKey(key) ? REDACTED : redact(val);
    }
    return output;
  }

  return value;
}
