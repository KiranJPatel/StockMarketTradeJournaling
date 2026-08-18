import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { KmsProvider } from "./kms-provider";

/**
 * Production implementation of KmsProvider (architecture doc §22: "AWS
 * KMS-backed data keys"). Not exercised against a live AWS account in
 * this environment — no network access to AWS KMS endpoints here — so
 * this is written against the documented `@aws-sdk/client-kms` v3 API
 * shape but hasn't been round-trip tested the way LocalKmsProvider's
 * equivalent logic has (see packages/domain-logic's encryption.service.spec.ts,
 * which exercises the exact same envelope-encryption contract this class
 * fulfills, just via the local dev provider). Verify against a real KMS
 * CMK before relying on this in production.
 */
export class AwsKmsProvider implements KmsProvider {
  private readonly client: KMSClient;

  constructor(region: string) {
    this.client = new KMSClient({ region });
  }

  async generateDataKey(keyId: string): Promise<{ plaintextKey: Buffer; wrappedKey: Buffer }> {
    const result = await this.client.send(
      new GenerateDataKeyCommand({ KeyId: keyId, KeySpec: "AES_256" }),
    );
    if (!result.Plaintext || !result.CiphertextBlob) {
      throw new Error("KMS GenerateDataKey returned no key material");
    }
    return {
      plaintextKey: Buffer.from(result.Plaintext),
      wrappedKey: Buffer.from(result.CiphertextBlob),
    };
  }

  async decryptDataKey(keyId: string, wrappedKey: Buffer): Promise<Buffer> {
    const result = await this.client.send(
      new DecryptCommand({ KeyId: keyId, CiphertextBlob: wrappedKey }),
    );
    if (!result.Plaintext) {
      throw new Error("KMS Decrypt returned no key material");
    }
    return Buffer.from(result.Plaintext);
  }
}
