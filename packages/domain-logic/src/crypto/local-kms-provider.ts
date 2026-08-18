import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { KmsProvider } from "./kms-provider";

/**
 * DEV/TEST ONLY. Wraps data keys with a locally-held master key instead
 * of a real KMS. Production MUST use an AWS KMS-backed implementation of
 * `KmsProvider` (architecture doc §22: "envelope-encrypted (AWS
 * KMS-backed data keys)") — this class exists so the rest of the system
 * (EncryptionService, broker token storage, every test in this package)
 * can be built and tested against the real `KmsProvider` interface
 * without needing AWS credentials or network access.
 *
 * The master key itself is never persisted by this class — the caller
 * supplies it (from an env var in dev, e.g. a random value generated
 * once for the local Docker Compose stack). Losing it makes every
 * wrapped key permanently unrecoverable, same failure mode as losing
 * access to a real KMS CMK.
 */
export class LocalKmsProvider implements KmsProvider {
  constructor(private readonly masterKey: Buffer) {
    if (masterKey.length !== 32) {
      throw new Error("LocalKmsProvider master key must be exactly 32 bytes (AES-256)");
    }
  }

  async generateDataKey(_keyId: string): Promise<{ plaintextKey: Buffer; wrappedKey: Buffer }> {
    const plaintextKey = randomBytes(32);
    const wrappedKey = this.wrap(plaintextKey);
    return { plaintextKey, wrappedKey };
  }

  async decryptDataKey(_keyId: string, wrappedKey: Buffer): Promise<Buffer> {
    return this.unwrap(wrappedKey);
  }

  /** Wire format: iv(12) || authTag(16) || ciphertext. Packed into one
   * buffer so the DB column storing `wrappedKey` doesn't need separate
   * iv/tag columns the way the encrypted field itself does (that
   * distinction is just a modeling choice made in the broker_connections
   * schema, not a security requirement either way). */
  private wrap(plaintextKey: Buffer): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([iv, authTag, ciphertext]);
  }

  private unwrap(wrapped: Buffer): Buffer {
    const iv = wrapped.subarray(0, 12);
    const authTag = wrapped.subarray(12, 28);
    const ciphertext = wrapped.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", this.masterKey, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}
