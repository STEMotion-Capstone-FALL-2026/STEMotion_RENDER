import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'minio';
import { config } from './config.js';

/**
 * Where a finished MP4 ends up.
 *
 * With MinIO configured the file is uploaded to object storage and the API
 * gets a presigned URL, which is what the proposal specifies. Without it the
 * file stays on local disk and is served from /videos, so a laptop with no
 * MinIO still produces a working clip.
 */

let client: Client | null = null;

const getClient = (): Client | null => {
  if (!config.storage.enabled) return null;
  if (!client) {
    client = new Client({
      endPoint: config.storage.endPoint,
      port: config.storage.port,
      useSSL: config.storage.useSSL,
      accessKey: config.storage.accessKey,
      secretKey: config.storage.secretKey,
    });
  }
  return client;
};

/** Creates the bucket on first use so no manual setup step is needed. */
const ensureBucket = async (c: Client): Promise<void> => {
  const exists = await c.bucketExists(config.storage.bucket).catch(() => false);
  if (!exists) {
    await c.makeBucket(config.storage.bucket, config.storage.region);
    console.log(`[storage] created bucket ${config.storage.bucket}`);
  }
};

export interface StoredVideo {
  url: string;
  storage: 'minio' | 'local';
}

/**
 * Publishes the rendered file and returns the URL the API should hand out.
 *
 * An upload failure is not fatal: the local file already exists, so the caller
 * falls back to serving it rather than losing a render that took minutes.
 */
export const storeVideo = async (localPath: string, fileName: string): Promise<StoredVideo> => {
  const localUrl = `${config.publicBaseUrl}/${fileName}`;
  const c = getClient();

  if (!c) {
    return { url: localUrl, storage: 'local' };
  }

  try {
    await ensureBucket(c);
    await c.fPutObject(config.storage.bucket, fileName, localPath, {
      'Content-Type': 'video/mp4',
    });

    const url = await c.presignedGetObject(
      config.storage.bucket,
      fileName,
      config.storage.urlExpirySeconds
    );

    console.log(`[storage] uploaded ${fileName} to bucket ${config.storage.bucket}`);

    if (config.storage.deleteLocalAfterUpload) {
      try {
        fs.unlinkSync(path.resolve(localPath));
      } catch (error) {
        console.warn('[storage] could not remove the local copy:', error);
      }
    }

    return { url, storage: 'minio' };
  } catch (error) {
    console.error('[storage] upload failed, serving the local file instead:', error);
    return { url: localUrl, storage: 'local' };
  }
};
