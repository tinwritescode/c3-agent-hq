import {
  type AttachmentResponseDto,
  confirmNoteAttachment,
  type PresignAttachmentDto,
  presignNoteAttachment,
} from '@c3/api-contract';
import type { ApiClient } from '@c3/web-data-access/api-client';

export type UploadPhase = 'uploading' | 'confirming';

export interface UploadProgressEvent {
  readonly phase: UploadPhase;
  readonly percent: number;
}

export class StorageUploadError extends Error {
  readonly filename: string;
  readonly status: number | undefined;

  constructor(filename: string, status?: number) {
    super(`storage upload failed for ${filename}`);
    this.name = 'StorageUploadError';
    this.filename = filename;
    this.status = status;
  }
}

/**
 * Direct-to-storage PUT via XMLHttpRequest so the Owner sees real upload progress events
 * without bytes ever passing through the API (ADR 0008).
 */
export function putToPresignedUrl(options: {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly file: File;
  readonly onProgress: (percent: number) => void;
}): Promise<void> {
  const { url, headers, file, onProgress } = options;

  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);

    for (const [name, value] of Object.entries(headers)) {
      xhr.setRequestHeader(name, value);
    }

    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable && event.total > 0) {
        const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onProgress(percent);
      }
    });

    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
      } else {
        reject(new StorageUploadError(file.name, xhr.status));
      }
    });

    xhr.addEventListener('error', () => {
      reject(new StorageUploadError(file.name));
    });

    xhr.addEventListener('abort', () => {
      reject(new StorageUploadError(file.name));
    });

    xhr.send(file);
  });
}

/**
 * Full presign -> direct PUT -> confirm lifecycle for one Attachment.
 */
export async function uploadAttachment(options: {
  readonly client: ApiClient;
  readonly noteId: string;
  readonly file: File;
  readonly body: PresignAttachmentDto;
  readonly onProgress: (event: UploadProgressEvent) => void;
}): Promise<AttachmentResponseDto> {
  const { client, noteId, file, body, onProgress } = options;

  onProgress({ phase: 'uploading', percent: 0 });

  const { data: presigned } = await presignNoteAttachment({
    client,
    path: { noteId },
    body,
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    throwOnError: true,
  });

  await putToPresignedUrl({
    url: presigned.upload.url,
    headers: presigned.upload.headers,
    file,
    onProgress: (percent) => {
      onProgress({ phase: 'uploading', percent });
    },
  });

  onProgress({ phase: 'confirming', percent: 100 });

  const { data: ready } = await confirmNoteAttachment({
    client,
    path: { noteId, attachmentId: presigned.attachment.id },
    throwOnError: true,
  });

  return ready;
}
