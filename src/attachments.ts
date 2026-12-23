import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { ObjectStore } from './storage.js';

/**
 * Files people attach to review comments. Kept in MinIO under attachments/ when it is enabled,
 * otherwise in a folder of the output directory. No public route serves either: only the API,
 * with the worker key, reads them, after checking who is asking.
 */
export const ATTACHMENTS = 'attachments';
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};
/** The API names every file with a fresh UUID; the name people see stays in its database. */
const KEY = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(pdf|docx|png|jpg|jpeg)$/;

export const isAttachmentKey = (key: string): boolean => KEY.test(key);
export const attachmentType = (key: string): string => TYPES[key.slice(key.lastIndexOf('.') + 1)];

export const createAttachmentStore = (o: { outputDir: string; store: ObjectStore | null }) => {
  const folder = path.join(o.outputDir, ATTACHMENTS);
  const local = (key: string) => path.join(folder, key);
  const remote = (key: string) => `${ATTACHMENTS}/${key}`;

  return {
    /** Like a clip, a file MinIO would not take stays in the folder and is read from there. */
    async save(key: string, data: Buffer): Promise<void> {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(local(key), data);
      if (!o.store) return;
      try {
        await o.store.put(remote(key), local(key), attachmentType(key));
        const stored = await o.store.stat(remote(key));
        if (stored?.size !== data.length) throw new Error(`stored size ${stored?.size ?? 'none'}, expected ${data.length}`);
        fs.unlinkSync(local(key));
      } catch (err) {
        console.error(`[attachments] upload of ${key} failed, keeping the local file:`, err);
      }
    },

    async open(key: string): Promise<{ size: number; stream: Readable } | null> {
      if (fs.existsSync(local(key))) {
        return { size: fs.statSync(local(key)).size, stream: fs.createReadStream(local(key)) };
      }
      const stored = o.store && (await o.store.stat(remote(key)));
      return stored ? { size: stored.size, stream: await o.store!.read(remote(key), 0, stored.size - 1) } : null;
    },

    async remove(key: string): Promise<void> {
      fs.rmSync(local(key), { force: true });
      if (o.store) await o.store.remove(remote(key));
    },
  };
};
