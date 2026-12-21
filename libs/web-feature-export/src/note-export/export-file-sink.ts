const CSV_MIME_TYPE = 'text/csv; charset=utf-8';

export type ExportSinkMode = 'opfs' | 'blob-fallback';

export interface ExportCompletedFile {
  /** Disk-backed `File` when OPFS is used, or an in-memory `Blob` on browsers without OPFS writes. */
  readonly blob: Blob;
  readonly mode: ExportSinkMode;
  readonly cleanup: () => Promise<void>;
}

/**
 * Writable destination for a streamed Note Export. Each chunk is written and released as it arrives
 * so the primary OPFS implementation never buffers the whole CSV in JavaScript memory.
 */
export interface ExportFileSink {
  readonly mode: ExportSinkMode;
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  finish(): Promise<ExportCompletedFile>;
  abort(): Promise<void>;
}

interface WritableFileHandle extends FileSystemFileHandle {
  createWritable(): Promise<FileSystemWritableFileStream>;
}

function hasCreateWritable(handle: FileSystemFileHandle): handle is WritableFileHandle {
  return 'createWritable' in handle && typeof handle.createWritable === 'function';
}

/**
 * Opens an Origin Private File System (OPFS) file sink so streamed CSV chunks go straight to disk
 * instead of accumulating in browser RAM. Falls back to an in-memory Blob sink when OPFS writable
 * streams are unavailable (such as restricted private browsing contexts).
 */
export async function openExportFileSink(): Promise<ExportFileSink> {
  if (typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function') {
    try {
      const root = await navigator.storage.getDirectory();
      const tempName = `c3-note-export-${crypto.randomUUID()}.csv`;
      const handle = await root.getFileHandle(tempName, { create: true });
      if (hasCreateWritable(handle)) {
        const writable = await handle.createWritable();
        let closed = false;
        const removeTempFile = async (): Promise<void> => {
          await root.removeEntry(tempName).catch(() => {});
        };
        return {
          mode: 'opfs',
          async write(chunk) {
            await writable.write(chunk);
          },
          async finish() {
            if (!closed) {
              closed = true;
              await writable.close();
            }
            const file = await handle.getFile();
            return {
              blob: file,
              mode: 'opfs',
              cleanup: removeTempFile,
            };
          },
          async abort() {
            if (!closed) {
              closed = true;
              await writable.abort().catch(() => {});
            }
            await removeTempFile();
          },
        };
      }
      await root.removeEntry(tempName).catch(() => {});
    } catch {
      // OPFS is unavailable in this browsing context; fall back below.
    }
  }

  return createBlobFallbackSink();
}

export function createBlobFallbackSink(): ExportFileSink {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  return {
    mode: 'blob-fallback',
    async write(chunk) {
      chunks.push(chunk);
    },
    async finish() {
      const blob = new Blob(chunks, { type: CSV_MIME_TYPE });
      chunks.length = 0;
      return {
        blob,
        mode: 'blob-fallback',
        cleanup: async () => {},
      };
    },
    async abort() {
      chunks.length = 0;
    },
  };
}

/**
 * Hands a disk-backed OPFS `File` (or fallback `Blob`) to the browser's native download manager
 * via a temporary object URL and returns a callback that revokes the URL after the download starts.
 */
export function triggerFileDownload(blob: Blob, filename: string): () => void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  return () => {
    URL.revokeObjectURL(url);
  };
}
