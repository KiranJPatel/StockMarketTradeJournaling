import { FactoryProvider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AwsKmsProvider, EncryptionService, KmsProvider, LocalKmsProvider } from "@stock-journal/domain-logic";

export const KMS_PROVIDER = "KMS_PROVIDER";

export const kmsProviderFactory: FactoryProvider<KmsProvider> = {
  provide: KMS_PROVIDER,
  inject: [ConfigService],
  useFactory: (config: ConfigService): KmsProvider => {
    if (config.get<string>("NODE_ENV") === "production") {
      return new AwsKmsProvider(config.getOrThrow<string>("AWS_REGION"));
    }

    const masterKeyB64 = config.get<string>("LOCAL_KMS_MASTER_KEY");
    if (!masterKeyB64) {
      throw new Error(
        "LOCAL_KMS_MASTER_KEY is required outside production. Generate one with:\n" +
          `  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
      );
    }
    return new LocalKmsProvider(Buffer.from(masterKeyB64, "base64"));
  },
};

export const encryptionServiceFactory: FactoryProvider<EncryptionService> = {
  provide: EncryptionService,
  inject: [KMS_PROVIDER],
  useFactory: (kms: KmsProvider): EncryptionService => new EncryptionService(kms),
};
