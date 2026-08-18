import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import { PresignedUpload } from "@stock-journal/shared";

const UPLOAD_TTL_SECONDS = 5 * 60;
const ALLOWED_CONTENT_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

@Injectable()
export class StorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicBaseUrl: string;

  constructor(config: ConfigService) {
    this.bucket = config.getOrThrow<string>("S3_BUCKET");
    this.publicBaseUrl = config.get<string>("S3_ENDPOINT", "http://localhost:9000");
    this.client = new S3Client({
      region: config.get<string>("S3_REGION", "ap-south-1"),
      endpoint: config.get<string>("S3_ENDPOINT"),
      forcePathStyle: true, // required for MinIO / non-AWS S3-compatible endpoints
      credentials: {
        accessKeyId: config.getOrThrow<string>("S3_ACCESS_KEY_ID"),
        secretAccessKey: config.getOrThrow<string>("S3_SECRET_ACCESS_KEY"),
      },
    });
  }

  async presignScreenshotUpload(userId: string, contentType: string): Promise<PresignedUpload> {
    const type = ALLOWED_CONTENT_TYPES.has(contentType) ? contentType : "image/png";
    const extension = type.split("/")[1];
    const key = `journal-screenshots/${userId}/${randomUUID()}.${extension}`;

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: type,
    });

    const uploadUrl = await getSignedUrl(this.client, command, { expiresIn: UPLOAD_TTL_SECONDS });

    return {
      uploadUrl,
      fileUrl: `${this.publicBaseUrl}/${this.bucket}/${key}`,
      expiresAt: new Date(Date.now() + UPLOAD_TTL_SECONDS * 1000).toISOString(),
    };
  }
}
