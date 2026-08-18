/**
 * Envelope-encryption key provider. `EncryptionService` never touches raw
 * key material directly except the ephemeral plaintext data key returned
 * here, which it discards immediately after use.
 *
 * Production implementation (not included in this package — lives in
 * apps/core/src/modules/broker/crypto/aws-kms-provider.ts) wraps
 * @aws-sdk/client-kms's GenerateDataKey / Decrypt calls. Dev/test use
 * LocalKmsProvider below. Both satisfy this interface, so
 * EncryptionService is identical in both environments — only the
 * provider passed to its constructor differs.
 */
export interface KmsProvider {
  /**
   * Asks KMS for a new 256-bit data key. Returns both the plaintext key
   * (for immediate use, then discard) and the KMS-wrapped ciphertext of
   * that key (safe to store — only KMS, or LocalKmsProvider's master key
   * in dev, can unwrap it).
   */
  generateDataKey(keyId: string): Promise<{ plaintextKey: Buffer; wrappedKey: Buffer }>;

  /** Unwraps a previously-wrapped data key back to plaintext. */
  decryptDataKey(keyId: string, wrappedKey: Buffer): Promise<Buffer>;
}
