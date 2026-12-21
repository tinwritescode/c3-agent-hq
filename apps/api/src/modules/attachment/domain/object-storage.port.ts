import { type AttachmentContentType, AttachmentStorageUnavailableError } from './attachment.model';

export const OBJECT_STORAGE_TOKEN = Symbol('OBJECT_STORAGE');

export interface PresignUploadParams {
  readonly key: string;
  readonly contentType: AttachmentContentType;
  readonly sizeBytes: number;
  readonly expiresInSeconds: number;
  readonly signal?: AbortSignal | undefined;
}

export interface PresignedUpload {
  readonly url: string;
  readonly method: 'PUT';
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: Date;
}

export interface HeadObjectParams {
  readonly key: string;
  readonly signal?: AbortSignal | undefined;
}

export interface StoredObjectMetadata {
  readonly sizeBytes: number;
  readonly contentType: string | undefined;
}

export interface PresignDownloadParams {
  readonly key: string;
  readonly filename: string;
  readonly contentType: AttachmentContentType;
  readonly expiresInSeconds: number;
  readonly signal?: AbortSignal | undefined;
}

export interface PresignedDownload {
  readonly url: string;
  readonly expiresAt: Date;
}

export interface DeleteObjectParams {
  readonly key: string;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Domain-owned port for S3-compatible object storage (ADR 0008).
 * Business rules depend only on this interface; S3 SDK calls live in infrastructure/.
 */
export interface ObjectStoragePort {
  presignUpload(params: PresignUploadParams): Promise<PresignedUpload>;
  headObject(params: HeadObjectParams): Promise<StoredObjectMetadata | undefined>;
  presignDownload(params: PresignDownloadParams): Promise<PresignedDownload>;
  deleteObject(params: DeleteObjectParams): Promise<void>;
}

export interface MemoryStoredObject {
  readonly body: Uint8Array;
  readonly contentType: string;
}

/**
 * In-memory ObjectStoragePort adapter for fast unit and HTTP tests without MinIO or mocking.
 */
export class MemoryObjectStorage implements ObjectStoragePort {
  private readonly objects = new Map<string, MemoryStoredObject>();
  private readonly baseUrl: string;

  constructor(options: { readonly baseUrl?: string } = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://memory-storage.local/c3-attachments').replace(
      /\/+$/,
      '',
    );
  }

  /** Stores an object in memory, simulating a direct browser PUT to the presigned URL. */
  putObject(key: string, data: { readonly body: Uint8Array; readonly contentType: string }): void {
    this.objects.set(key, {
      body: new Uint8Array(data.body),
      contentType: data.contentType,
    });
  }

  getObject(key: string): MemoryStoredObject | undefined {
    return this.objects.get(key);
  }

  async presignUpload(params: PresignUploadParams): Promise<PresignedUpload> {
    const expiresAt = new Date(Date.now() + params.expiresInSeconds * 1000);
    const query = new URLSearchParams({
      op: 'put',
      expires: String(Math.floor(expiresAt.getTime() / 1000)),
      size: String(params.sizeBytes),
      type: params.contentType,
    });
    return {
      url: `${this.baseUrl}/${params.key}?${query.toString()}`,
      method: 'PUT',
      headers: {
        'Content-Type': params.contentType,
      },
      expiresAt,
    };
  }

  async headObject(params: HeadObjectParams): Promise<StoredObjectMetadata | undefined> {
    const stored = this.objects.get(params.key);
    if (!stored) {
      return undefined;
    }
    return {
      sizeBytes: stored.body.byteLength,
      contentType: stored.contentType,
    };
  }

  async presignDownload(params: PresignDownloadParams): Promise<PresignedDownload> {
    const expiresAt = new Date(Date.now() + params.expiresInSeconds * 1000);
    const query = new URLSearchParams({
      op: 'get',
      expires: String(Math.floor(expiresAt.getTime() / 1000)),
      filename: params.filename,
      type: params.contentType,
    });
    return {
      url: `${this.baseUrl}/${params.key}?${query.toString()}`,
      expiresAt,
    };
  }

  async deleteObject(params: DeleteObjectParams): Promise<void> {
    this.objects.delete(params.key);
  }
}

/**
 * Fallback adapter used at runtime when S3 environment variables are not configured.
 * Allows C3 Core API startup without S3 while failing Attachment operations clearly.
 */
export class UnconfiguredObjectStorage implements ObjectStoragePort {
  async presignUpload(): Promise<never> {
    throw new AttachmentStorageUnavailableError('object storage is not configured');
  }

  async headObject(): Promise<never> {
    throw new AttachmentStorageUnavailableError('object storage is not configured');
  }

  async presignDownload(): Promise<never> {
    throw new AttachmentStorageUnavailableError('object storage is not configured');
  }

  async deleteObject(): Promise<never> {
    throw new AttachmentStorageUnavailableError('object storage is not configured');
  }
}
