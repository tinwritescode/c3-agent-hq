import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import type { AppLogger } from '../../../platform/logger/logger';
import {
  AttachmentAbortedError,
  AttachmentStorageUnavailableError,
  formatInlineContentDisposition,
} from '../domain/attachment.model';
import type {
  DeleteObjectParams,
  HeadObjectParams,
  ObjectStoragePort,
  PresignDownloadParams,
  PresignedDownload,
  PresignedUpload,
  PresignUploadParams,
  StoredObjectMetadata,
} from '../domain/object-storage.port';

export interface S3ObjectStorageConfig {
  readonly endpoint?: string | undefined;
  /**
   * Optional browser-reachable endpoint used when signing presigned URLs (e.g. `http://localhost:9000`
   * when `endpoint` is Docker-internal `http://minio:9000`), preserving a valid SigV4 `Host` header.
   */
  readonly publicEndpoint?: string | undefined;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
  readonly log?: AppLogger | undefined;
}

function isS3NotFoundError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  if ('name' in err && (err.name === 'NotFound' || err.name === 'NoSuchKey')) {
    return true;
  }
  if (
    '$metadata' in err &&
    typeof err.$metadata === 'object' &&
    err.$metadata !== null &&
    'httpStatusCode' in err.$metadata &&
    err.$metadata.httpStatusCode === 404
  ) {
    return true;
  }
  return false;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') {
    return true;
  }
  return typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError';
}

function createS3Client(options: {
  readonly endpoint: string | undefined;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
}): S3Client {
  const config: S3ClientConfig = {
    region: options.region,
    forcePathStyle: options.forcePathStyle,
    credentials: {
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
    },
    // Avoid injecting placeholder CRC32 checksum query parameters into presigned browser PUT URLs.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  };
  if (options.endpoint !== undefined && options.endpoint !== '') {
    config.endpoint = options.endpoint;
  }
  return new S3Client(config);
}

/**
 * S3-compatible ObjectStoragePort adapter (MinIO locally, S3/R2 in production).
 * Objects stay private; browsers receive short-lived SigV4 presigned PUT/GET URLs.
 */
export class S3ObjectStorage implements ObjectStoragePort {
  private readonly internalClient: S3Client;
  private readonly presignClient: S3Client;
  private readonly bucket: string;
  private readonly log?: AppLogger | undefined;

  constructor(cfg: S3ObjectStorageConfig) {
    this.bucket = cfg.bucket;
    this.log = cfg.log;

    const trimmedEndpoint = cfg.endpoint?.trim() ?? '';
    const endpoint = trimmedEndpoint === '' ? undefined : trimmedEndpoint;
    const trimmedPublicEndpoint = cfg.publicEndpoint?.trim() ?? '';
    const publicEndpoint = trimmedPublicEndpoint === '' ? endpoint : trimmedPublicEndpoint;

    this.internalClient = createS3Client({
      endpoint,
      region: cfg.region,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      forcePathStyle: cfg.forcePathStyle,
    });

    this.presignClient =
      publicEndpoint === endpoint
        ? this.internalClient
        : createS3Client({
            endpoint: publicEndpoint,
            region: cfg.region,
            accessKeyId: cfg.accessKeyId,
            secretAccessKey: cfg.secretAccessKey,
            forcePathStyle: cfg.forcePathStyle,
          });
  }

  async presignUpload(params: PresignUploadParams): Promise<PresignedUpload> {
    const expiresAt = new Date(Date.now() + params.expiresInSeconds * 1000);
    try {
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: params.key,
        ContentType: params.contentType,
        ContentLength: params.sizeBytes,
      });
      const url = await getSignedUrl(this.presignClient, command, {
        expiresIn: params.expiresInSeconds,
      });
      return {
        url,
        method: 'PUT',
        headers: {
          'Content-Type': params.contentType,
        },
        expiresAt,
      };
    } catch (err) {
      throw this.translateError(err, 'presign upload');
    }
  }

  async headObject(params: HeadObjectParams): Promise<StoredObjectMetadata | undefined> {
    try {
      const result = await this.internalClient.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: params.key,
        }),
        params.signal ? { abortSignal: params.signal } : undefined,
      );
      return {
        sizeBytes: result.ContentLength ?? 0,
        contentType: result.ContentType,
      };
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return undefined;
      }
      throw this.translateError(err, 'head object');
    }
  }

  async presignDownload(params: PresignDownloadParams): Promise<PresignedDownload> {
    const expiresAt = new Date(Date.now() + params.expiresInSeconds * 1000);
    try {
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: params.key,
        ResponseContentType: params.contentType,
        ResponseContentDisposition: formatInlineContentDisposition(params.filename),
      });
      const url = await getSignedUrl(this.presignClient, command, {
        expiresIn: params.expiresInSeconds,
      });
      return { url, expiresAt };
    } catch (err) {
      throw this.translateError(err, 'presign download');
    }
  }

  async deleteObject(params: DeleteObjectParams): Promise<void> {
    try {
      await this.internalClient.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: params.key,
        }),
        params.signal ? { abortSignal: params.signal } : undefined,
      );
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return;
      }
      throw this.translateError(err, 'delete object');
    }
  }

  destroy(): void {
    this.internalClient.destroy();
    if (this.presignClient !== this.internalClient) {
      this.presignClient.destroy();
    }
  }

  private translateError(err: unknown, operation: string): Error {
    if (isAbortError(err)) {
      return new AttachmentAbortedError();
    }
    this.log?.error({ err, operation, bucket: this.bucket }, 's3 object storage error');
    return new AttachmentStorageUnavailableError(`object storage ${operation} failed`);
  }
}
