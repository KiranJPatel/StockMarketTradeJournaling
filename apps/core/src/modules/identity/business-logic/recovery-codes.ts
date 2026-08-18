import { randomBytes } from "node:crypto";

/** Generates N human-typeable one-time recovery codes, e.g. "7F3K-9QXR".
 * Pure function so it's testable without touching argon2 or the DB. */
export function generateRecoveryCodes(count = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = randomBytes(5).toString("hex").toUpperCase(); // 10 hex chars
    codes.push(`${bytes.slice(0, 5)}-${bytes.slice(5, 10)}`);
  }
  return codes;
}
