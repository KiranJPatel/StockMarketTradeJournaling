import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { KmsProvider } from "./kms-provider";

export interface EncryptedField {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  wrappedDataKey: Buffer;
}

/**
 * Envelope encryption for a single sensitive field (a broker access
 * token, here). Each field gets its own fresh data key from KMS — never
 * a key reused across records — so compromising one wrapped key exposes
 * exactly one field, not the whole table.
 *
 * Callers: apps/core's BrokerService calls `encryptField` once, at
 * connect time, to produce what gets written to broker_connections.
 * `decryptField` is called ONLY from inside a Temporal activity
 * (architecture doc §22) — apps/core never calls it. That boundary is
 * enforced by where this class is imported from, not by anything in this
 * file itself, so it's worth re-stating here: if you're adding a call to
 * `decryptField` inside apps/core's HTTP request path, stop — that's the
 * one thing this design is built to prevent.
 */
export class EncryptionService {
  constructor(private readonly kms: KmsProvider) {}

  async encryptField(plaintext: string, keyId: string): Promise<EncryptedField> {
    const { plaintextKey, wrappedKey } = await this.kms.generateDataKey(keyId);
    try {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", plaintextKey, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const authTag = cipher.getAuthTag();
      return { ciphertext, iv, authTag, wrappedDataKey: wrappedKey };
    } finally {
      plaintextKey.fill(0); // scrub the plaintext data key from memory
    }
  }

  async decryptField(encrypted: EncryptedField, keyId: string): Promise<string> {
    const plaintextKey = await this.kms.decryptDataKey(keyId, encrypted.wrappedDataKey);
    try {
      const decipher = createDecipheriv("aes-256-gcm", plaintextKey, encrypted.iv);
      decipher.setAuthTag(encrypted.authTag);
      const plaintext = Buffer.concat([decipher.update(encrypted.ciphertext), decipher.final()]);
      return plaintext.toString("utf8");
    } finally {
      plaintextKey.fill(0);
    }
  }
}
