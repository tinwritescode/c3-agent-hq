import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';

import { dockerEnvironment, externalStorageConfig } from '../env/env';

import { freePort } from './free-port';

const run = promisify(execFile);

const MINIO_IMAGE = 'pgsty/minio:RELEASE.2026-08-04T00-00-00Z';
const READY_TIMEOUT_MS = 30_000;

export interface Storage {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
  readonly stop: () => Promise<void>;
}

/**
 * Provisions a private MinIO bucket for an E2E run:
 *   - Uses `TEST_S3_ENDPOINT` when already running (e.g. CI service or `make up` with CORS `*`).
 *   - Otherwise starts an ephemeral MinIO container on an OS-assigned port with wildcard CORS
 *     so the built web app on its own random port can upload directly from Chromium.
 */
export async function startStorage(): Promise<Storage> {
  const external = externalStorageConfig();
  if (external !== undefined) {
    const { endpoint, accessKey, secretKey, region } = external;
    const bucket = `c3-e2e-${randomBytes(6).toString('hex')}`;
    const client = createClient({ endpoint, region, accessKey, secretKey });

    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    return {
      endpoint,
      region,
      bucket,
      accessKey,
      secretKey,
      stop: async () => {
        try {
          await emptyAndDeleteBucket(client, bucket);
        } finally {
          client.destroy();
        }
      },
    };
  }

  const port = await freePort();
  const accessKey = `c3-e2e-${randomBytes(4).toString('hex')}`;
  const secretKey = randomBytes(16).toString('hex');
  const region = 'us-east-1';
  const bucket = `c3-e2e-${randomBytes(6).toString('hex')}`;
  const containerName = `c3-e2e-minio-${randomBytes(4).toString('hex')}`;
  const endpoint = `http://127.0.0.1:${port}`;

  await run(
    'docker',
    [
      'run',
      '--detach',
      '--rm',
      '--name',
      containerName,
      '-p',
      `127.0.0.1:${port}:9000`,
      '-e',
      `MINIO_ROOT_USER=${accessKey}`,
      '-e',
      `MINIO_ROOT_PASSWORD=${secretKey}`,
      '-e',
      'MINIO_API_CORS_ALLOW_ORIGIN=*',
      MINIO_IMAGE,
      'server',
      '/data',
    ],
    { env: dockerEnvironment() },
  );

  const stopContainer = async () => {
    await run('docker', ['rm', '-f', containerName], { env: dockerEnvironment() }).catch(() => {});
  };

  try {
    await waitForMinioReady(endpoint);
    const client = createClient({ endpoint, region, accessKey, secretKey });
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
    } finally {
      client.destroy();
    }
    return {
      endpoint,
      region,
      bucket,
      accessKey,
      secretKey,
      stop: stopContainer,
    };
  } catch (error) {
    await stopContainer();
    throw error;
  }
}

function createClient(options: {
  readonly endpoint: string;
  readonly region: string;
  readonly accessKey: string;
  readonly secretKey: string;
}): S3Client {
  return new S3Client({
    endpoint: options.endpoint,
    region: options.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: options.accessKey,
      secretAccessKey: options.secretKey,
    },
  });
}

async function waitForMinioReady(endpoint: string): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${endpoint}/minio/health/ready`);
      if (response.ok) {
        return;
      }
    } catch {
      // MinIO still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`MinIO did not become ready at ${endpoint} within ${READY_TIMEOUT_MS}ms`);
}

async function emptyAndDeleteBucket(client: S3Client, bucket: string): Promise<void> {
  let continuationToken: string | undefined;
  do {
    const listed = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: continuationToken }),
    );
    const keys = (listed.Contents ?? [])
      .map((item) => item.Key)
      .filter((key): key is string => key !== undefined);
    if (keys.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: keys.map((Key) => ({ Key })) },
        }),
      );
    }
    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (continuationToken !== undefined);

  await client.send(new DeleteBucketCommand({ Bucket: bucket }));
}
