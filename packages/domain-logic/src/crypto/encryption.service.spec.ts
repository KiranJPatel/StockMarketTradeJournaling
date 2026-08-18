import { randomBytes } from "node:crypto";
import { EncryptionService } from "./encryption.service";
import { LocalKmsProvider } from "./local-kms-provider";

function makeService(): EncryptionService {
  const masterKey = randomBytes(32);
  return new EncryptionService(new LocalKmsProvider(masterKey));
}

describe("EncryptionService (via LocalKmsProvider)", () => {
  it("round-trips a plaintext value", async () => {
    const service = makeService();
    const encrypted = await service.encryptField("super-secret-access-token", "broker-token-key");
    const decrypted = await service.decryptField(encrypted, "broker-token-key");
    expect(decrypted).toBe("super-secret-access-token");
  });

  it("never stores the plaintext anywhere in the encrypted output", async () => {
    const service = makeService();
    const plaintext = "zerodha-access-token-abc123xyz";
    const encrypted = await service.encryptField(plaintext, "key-1");

    const serialized = Buffer.concat([
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.authTag,
      encrypted.wrappedDataKey,
    ]).toString("latin1");

    expect(serialized).not.toContain(plaintext);
  });

  it("uses a different data key (and thus different ciphertext) for every field, even with identical plaintext", async () => {
    const service = makeService();
    const a = await service.encryptField("same-token", "key-1");
    const b = await service.encryptField("same-token", "key-1");

    expect(a.wrappedDataKey.equals(b.wrappedDataKey)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it("fails closed when the ciphertext is tampered with (GCM auth tag mismatch)", async () => {
    const service = makeService();
    const encrypted = await service.encryptField("token-value", "key-1");
    encrypted.ciphertext[0] ^= 0xff; // flip a bit

    await expect(service.decryptField(encrypted, "key-1")).rejects.toThrow();
  });

  it("fails closed when the wrapped data key is tampered with", async () => {
    const service = makeService();
    const encrypted = await service.encryptField("token-value", "key-1");
    encrypted.wrappedDataKey[0] ^= 0xff;

    await expect(service.decryptField(encrypted, "key-1")).rejects.toThrow();
  });

  it("cannot decrypt data wrapped under a different master key", async () => {
    const serviceA = new EncryptionService(new LocalKmsProvider(randomBytes(32)));
    const serviceB = new EncryptionService(new LocalKmsProvider(randomBytes(32)));

    const encrypted = await serviceA.encryptField("token-value", "key-1");
    await expect(serviceB.decryptField(encrypted, "key-1")).rejects.toThrow();
  });
});

describe("LocalKmsProvider", () => {
  it("rejects a master key that isn't exactly 32 bytes", () => {
    expect(() => new LocalKmsProvider(randomBytes(16))).toThrow(/32 bytes/);
    expect(() => new LocalKmsProvider(randomBytes(48))).toThrow(/32 bytes/);
  });
});
