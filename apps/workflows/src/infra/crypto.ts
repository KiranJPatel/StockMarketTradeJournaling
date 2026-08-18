import { AwsKmsProvider, EncryptionService, KmsProvider, LocalKmsProvider } from "@stock-journal/domain-logic";

let cachedService: EncryptionService | null = null;

/** Same environment-based swap as apps/core's kms.providers.ts — the two
 * are not shared code because they're two different processes with
 * different config sources, but they must produce equivalent behavior
 * given equivalent env vars, since apps/core encrypts a token at connect
 * time and this is what decrypts it later. */
export function getEncryptionService(): EncryptionService {
  if (cachedService) return cachedService;

  let kms: KmsProvider;
  if (process.env.NODE_ENV === "production") {
    kms = new AwsKmsProvider(requireEnv("AWS_REGION"));
  } else {
    const masterKeyB64 = requireEnv("LOCAL_KMS_MASTER_KEY");
    kms = new LocalKmsProvider(Buffer.from(masterKeyB64, "base64"));
  }

  cachedService = new EncryptionService(kms);
  return cachedService;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}
