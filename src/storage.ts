import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { Client } from 'minio';
import { config } from './config.js';
import { createAttachmentStore } from './attachments.js';

/**
 * Where finished MP4s live.
 *
 * With MinIO enabled (USE_MINIO=true) every clip is uploaded to the bucket, which is the store
 * of record, as the proposal specifies. The link handed to the API is still this worker's own
 * /videos/<file> URL: the worker streams the clip out of MinIO, so the link never expires and
 * MinIO itself never has to be reachable from the internet (only the worker is, over Tailscale
 * Funnel). Without MinIO the clip stays on local disk and is served from there.
 *
 * A failed upload is not fatal: the local file is kept and served, so a render that took
 * minutes is never lost to a storage hiccup.
 */

/** Withdrawn clips go here; no route serves this prefix or folder. */
export const QUARANTINE = 'quarantine';

export interface StoredObject {
  size: number;
  lastModified: Date;
}

/** The few object-storage operations the worker needs. */
export interface ObjectStore {
  put(name: string, localPath: string, contentType?: string): Promise<void>;
  /** null when the object does not exist. */
  stat(name: string): Promise<StoredObject | null>;
  /** Bytes start..end, both inclusive. */
  read(name: string, start: number, end: number): Promise<Readable>;
  list(prefix: string): Promise<Array<StoredObject & { name: string }>>;
  move(from: string, to: string): Promise<void>;
  /** Removing an object that does not exist is not an error. */
  remove(name: string): Promise<void>;
}

export interface MinioSettings {
  endPoint: string;
  port: number;
  useSSL: boolean;
  accessKey: string;
  secretKey: string;
  bucket: string;
  region: string;
}

const isMissing = (err: any): boolean =>
  err?.code === 'NotFound' || err?.code === 'NoSuchKey' || err?.code === 'NoSuchObject';

export const minioStore = (s: MinioSettings): ObjectStore => {
  const c = new Client({
    endPoint: s.endPoint,
    port: s.port,
    useSSL: s.useSSL,
    accessKey: s.accessKey,
    secretKey: s.secretKey,
  });
  let bucketReady: Promise<void> | null = null;
  /** Creates the bucket on first use, so no manual setup step is needed. */
  const ensureBucket = (): Promise<void> => {
    bucketReady ??= (async () => {
      if (!(await c.bucketExists(s.bucket))) {
        await c.makeBucket(s.bucket, s.region);
        console.log(`[storage] created bucket ${s.bucket}`);
      }
    })().catch((err) => {
      bucketReady = null;
      throw err;
    });
    return bucketReady;
  };

  return {
    async put(name, localPath, contentType = 'video/mp4') {
      await ensureBucket();
      await c.fPutObject(s.bucket, name, localPath, { 'Content-Type': contentType });
    },
    async stat(name) {
      try {
        const st = await c.statObject(s.bucket, name);
        return { size: st.size, lastModified: st.lastModified };
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },
    read(name, start, end) {
      return c.getPartialObject(s.bucket, name, start, end - start + 1);
    },
    async list(prefix) {
      await ensureBucket();
      const items: Array<StoredObject & { name: string }> = [];
      for await (const it of c.listObjectsV2(s.bucket, prefix, false)) {
        if (it.name) items.push({ name: it.name, size: it.size, lastModified: it.lastModified });
      }
      return items;
    },
    async move(from, to) {
      await c.copyObject(s.bucket, to, `/${s.bucket}/${from}`);
      await c.removeObject(s.bucket, from);
    },
    async remove(name) {
      await c.removeObject(s.bucket, name);
    },
  };
};

export interface VideoStoreOptions {
  outputDir: string;
  publicBaseUrl: string;
  store: ObjectStore | null;
  deleteLocalAfterUpload: boolean;
}

export interface FoundVideo {
  size: number;
  source: 'minio' | 'local';
  open(start: number, end: number): Promise<Readable>;
}

export interface ListedVideo {
  filename: string;
  url: string;
  size: number;
  createdAt: number;
}

export type QuarantineResult = 'QUARANTINED' | 'ALREADY_QUARANTINED' | 'NOT_FOUND';

export interface BackfillReport {
  uploaded: string[];
  alreadyStored: string[];
  removedLocal: string[];
  failed: string[];
}

export const createVideoStore = (o: VideoStoreOptions) => {
  const local = (name: string) => path.join(o.outputDir, name);
  const localQuarantined = (name: string) => path.join(o.outputDir, QUARANTINE, name);
  const remoteQuarantined = (name: string) => `${QUARANTINE}/${name}`;
  const isFile = (p: string) => fs.existsSync(p) && fs.statSync(p).isFile();

  const removeLocal = (p: string, name: string): boolean => {
    try {
      fs.unlinkSync(p);
      return true;
    } catch (err) {
      console.warn(`[storage] could not remove the local copy of ${name}:`, err);
      return false;
    }
  };

  /** Uploads one file, verifies the stored size, and removes the local copy when configured. */
  const upload = async (localPath: string, objectName: string): Promise<{ removedLocal: boolean }> => {
    const store = o.store!;
    await store.put(objectName, localPath);
    const stored = await store.stat(objectName);
    const size = fs.statSync(localPath).size;
    if (!stored || stored.size !== size) {
      throw new Error(`stored size ${stored?.size ?? 'none'} does not match local size ${size}`);
    }
    return { removedLocal: o.deleteLocalAfterUpload && removeLocal(localPath, objectName) };
  };

  return {
    mode: (o.store ? 'minio' : 'local') as 'minio' | 'local',

    /** Publishes a finished render and returns the stable link the API keeps. */
    async save(localPath: string, fileName: string): Promise<{ url: string; storage: 'minio' | 'local' }> {
      const url = `${o.publicBaseUrl}/${fileName}`;
      if (!o.store) return { url, storage: 'local' };
      try {
        await upload(localPath, fileName);
        console.log(`[storage] stored ${fileName} in MinIO`);
        return { url, storage: 'minio' };
      } catch (err) {
        console.error(`[storage] upload of ${fileName} failed, serving the local file instead:`, err);
        return { url, storage: 'local' };
      }
    },

    /** A served clip: a local copy first (an upload that failed), then MinIO. */
    async find(fileName: string): Promise<FoundVideo | null> {
      const p = local(fileName);
      if (isFile(p)) {
        return {
          size: fs.statSync(p).size,
          source: 'local',
          open: async (start, end) => fs.createReadStream(p, { start, end }),
        };
      }
      if (!o.store) return null;
      const st = await o.store.stat(fileName);
      if (!st) return null;
      const store = o.store;
      return { size: st.size, source: 'minio', open: (start, end) => store.read(fileName, start, end) };
    },

    /** Served clips whose name starts with prefix, newest first. */
    async list(prefix: string): Promise<ListedVideo[]> {
      const byName = new Map<string, ListedVideo>();
      const add = (filename: string, size: number, createdAt: number) => {
        if (!filename.startsWith(prefix) || !filename.endsWith('.mp4')) return;
        if (!byName.has(filename)) {
          byName.set(filename, { filename, url: `${o.publicBaseUrl}/${filename}`, size, createdAt });
        }
      };
      if (fs.existsSync(o.outputDir)) {
        for (const f of fs.readdirSync(o.outputDir)) {
          const p = local(f);
          if (isFile(p)) {
            const st = fs.statSync(p);
            add(f, st.size, st.mtimeMs);
          }
        }
      }
      if (o.store) {
        for (const it of await o.store.list(prefix)) add(it.name, it.size, it.lastModified.getTime());
      }
      return [...byName.values()].sort((a, b) => b.createdAt - a.createdAt);
    },

    /** Moves a withdrawn clip out of what is served, wherever it is stored. Idempotent. */
    async quarantine(fileName: string): Promise<QuarantineResult> {
      let moved = false;
      const p = local(fileName);
      if (isFile(p)) {
        fs.mkdirSync(path.join(o.outputDir, QUARANTINE), { recursive: true });
        fs.renameSync(p, localQuarantined(fileName));
        moved = true;
      }
      if (o.store && (await o.store.stat(fileName))) {
        await o.store.move(fileName, remoteQuarantined(fileName));
        moved = true;
      }
      if (moved) return 'QUARANTINED';
      if (isFile(localQuarantined(fileName))) return 'ALREADY_QUARANTINED';
      if (o.store && (await o.store.stat(remoteQuarantined(fileName)))) return 'ALREADY_QUARANTINED';
      return 'NOT_FOUND';
    },

    /**
     * Uploads clips rendered before MinIO was enabled, quarantined ones under quarantine/.
     * Skips a clip MinIO already holds at the same size; removes local copies when configured.
     */
    async backfill(): Promise<BackfillReport> {
      if (!o.store) throw new Error('MinIO is not enabled (USE_MINIO=true)');
      const report: BackfillReport = { uploaded: [], alreadyStored: [], removedLocal: [], failed: [] };
      const dirs: Array<[string, (f: string) => string]> = [
        [o.outputDir, (f) => f],
        [path.join(o.outputDir, QUARANTINE), remoteQuarantined],
      ];
      for (const [dir, objectName] of dirs) {
        if (!fs.existsSync(dir)) continue;
        for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.mp4')).sort()) {
          const p = path.join(dir, f);
          if (!isFile(p)) continue;
          const name = objectName(f);
          try {
            const stored = await o.store.stat(name);
            if (stored && stored.size === fs.statSync(p).size) {
              report.alreadyStored.push(name);
              if (o.deleteLocalAfterUpload && removeLocal(p, name)) report.removedLocal.push(name);
              continue;
            }
            const { removedLocal } = await upload(p, name);
            report.uploaded.push(name);
            if (removedLocal) report.removedLocal.push(name);
          } catch (err: any) {
            console.error(`[storage] backfill of ${name} failed: ${err?.message ?? err}`);
            report.failed.push(name);
          }
        }
      }
      return report;
    },
  };
};

export type VideoStore = ReturnType<typeof createVideoStore>;

const objectStore = config.storage.enabled ? minioStore(config.storage) : null;

export const attachmentStore = createAttachmentStore({ outputDir: config.outputDir, store: objectStore });

export const videoStore: VideoStore = createVideoStore({
  outputDir: config.outputDir,
  publicBaseUrl: config.publicBaseUrl,
  store: objectStore,
  deleteLocalAfterUpload: config.storage.deleteLocalAfterUpload,
});

export const storeVideo = (localPath: string, fileName: string) => videoStore.save(localPath, fileName);
