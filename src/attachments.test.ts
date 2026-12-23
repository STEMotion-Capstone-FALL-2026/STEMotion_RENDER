import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { attachmentType, createAttachmentStore, isAttachmentKey } from './attachments.js';
import type { ObjectStore } from './storage.js';

const KEY = '0f8fad5b-d9cb-469f-a165-70867728950e.pdf';

const temp = (t: { after: (fn: () => void) => void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stemotion-attach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const minio = (down = false) => {
  const objects = new Map<string, { data: Buffer; type?: string }>();
  const store = {
    put: async (name: string, localPath: string, type?: string) => {
      if (down) throw new Error('minio down');
      objects.set(name, { data: fs.readFileSync(localPath), type });
    },
    stat: async (name: string) => {
      const o = objects.get(name);
      return o ? { size: o.data.length, lastModified: new Date() } : null;
    },
    read: async (name: string, start: number, end: number) => Readable.from([objects.get(name)!.data.subarray(start, end + 1)]),
    remove: async (name: string) => { objects.delete(name); },
  } as unknown as ObjectStore;
  return { store, objects };
};

test('only names the API makes are accepted', () => {
  assert.ok(isAttachmentKey(KEY));
  for (const bad of ['../secret.pdf', 'a.pdf', KEY.replace('.pdf', '.exe'), KEY.replace('.pdf', ''), `x/${KEY}`]) {
    assert.equal(isAttachmentKey(bad), false, bad);
  }
  assert.equal(attachmentType(KEY), 'application/pdf');
});

test('with MinIO the file lives there only, and is removed from there', async (t) => {
  const dir = temp(t);
  const { store, objects } = minio();
  const files = createAttachmentStore({ outputDir: dir, store });
  await files.save(KEY, Buffer.from('nội dung'));
  assert.deepEqual([...objects.keys()], [`attachments/${KEY}`]);
  assert.equal(objects.get(`attachments/${KEY}`)!.type, 'application/pdf');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'attachments')), []);
  const opened = await files.open(KEY);
  assert.equal(opened!.size, Buffer.byteLength('nội dung'));
  assert.equal((await buffer(opened!.stream)).toString(), 'nội dung');
  await files.remove(KEY);
  assert.equal(await files.open(KEY), null);
});

test('without MinIO, or when it is down, the folder keeps the file', async (t) => {
  for (const store of [null, minio(true).store]) {
    const files = createAttachmentStore({ outputDir: temp(t), store });
    await files.save(KEY, Buffer.from('abc'));
    assert.equal((await buffer((await files.open(KEY))!.stream)).toString(), 'abc');
    await files.remove(KEY);
    assert.equal(await files.open(KEY), null);
  }
});
