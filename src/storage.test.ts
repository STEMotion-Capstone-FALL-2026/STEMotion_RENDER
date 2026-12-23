import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { createVideoStore, type ObjectStore, type StoredObject } from './storage.js';
import { parseByteRange } from './byteRange.js';

/** In-memory stand-in for MinIO. */
const memoryStore = (opts: { failPut?: boolean; truncate?: boolean } = {}) => {
  const objects = new Map<string, { data: Buffer; lastModified: Date }>();
  const store: ObjectStore = {
    async put(name, localPath) {
      if (opts.failPut) throw new Error('minio down');
      const data = fs.readFileSync(localPath);
      objects.set(name, { data: opts.truncate ? data.subarray(1) : data, lastModified: new Date() });
    },
    async stat(name): Promise<StoredObject | null> {
      const o = objects.get(name);
      return o ? { size: o.data.length, lastModified: o.lastModified } : null;
    },
    async read(name, start, end) {
      return Readable.from([objects.get(name)!.data.subarray(start, end + 1)]);
    },
    async list(prefix) {
      return [...objects.entries()]
        .filter(([n]) => n.startsWith(prefix) && !n.slice(prefix.length).includes('/'))
        .map(([name, o]) => ({ name, size: o.data.length, lastModified: o.lastModified }));
    },
    async move(from, to) {
      objects.set(to, objects.get(from)!);
      objects.delete(from);
    },
    async remove(name) {
      objects.delete(name);
    },
  };
  return { store, objects };
};

const tempOutput = (t: { after: (fn: () => void) => void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stemotion-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const BASE = 'https://worker.example/videos';

test('a finished clip is stored in MinIO, the local render removed, and the link is the worker URL', async (t) => {
  const dir = tempOutput(t);
  const { store, objects } = memoryStore();
  const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store, deleteLocalAfterUpload: true });
  fs.writeFileSync(path.join(dir, 'stem_s1_a.mp4'), 'clip bytes');

  const saved = await videos.save(path.join(dir, 'stem_s1_a.mp4'), 'stem_s1_a.mp4');

  assert.deepEqual(saved, { url: `${BASE}/stem_s1_a.mp4`, storage: 'minio' });
  assert.equal(objects.get('stem_s1_a.mp4')!.data.toString(), 'clip bytes');
  assert.equal(fs.existsSync(path.join(dir, 'stem_s1_a.mp4')), false, 'MinIO is the only copy');

  const found = await videos.find('stem_s1_a.mp4');
  assert.equal(found!.source, 'minio');
  assert.equal(found!.size, 10);
  assert.equal(await text(await found!.open(5, 9)), 'bytes', 'a range is read out of MinIO');
});

test('MINIO_DELETE_LOCAL=false keeps the local render next to the MinIO copy', async (t) => {
  const dir = tempOutput(t);
  const { store, objects } = memoryStore();
  const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store, deleteLocalAfterUpload: false });
  fs.writeFileSync(path.join(dir, 'stem_s1_a.mp4'), 'clip bytes');

  await videos.save(path.join(dir, 'stem_s1_a.mp4'), 'stem_s1_a.mp4');

  assert.ok(objects.has('stem_s1_a.mp4'));
  assert.ok(fs.existsSync(path.join(dir, 'stem_s1_a.mp4')));
});

test('a failed or short upload keeps the local render, which is still served', async (t) => {
  for (const opts of [{ failPut: true }, { truncate: true }]) {
    const dir = tempOutput(t);
    const { store } = memoryStore(opts);
    const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store, deleteLocalAfterUpload: true });
    fs.writeFileSync(path.join(dir, 'stem_s1_a.mp4'), 'clip bytes');

    const saved = await videos.save(path.join(dir, 'stem_s1_a.mp4'), 'stem_s1_a.mp4');

    assert.deepEqual(saved, { url: `${BASE}/stem_s1_a.mp4`, storage: 'local' }, JSON.stringify(opts));
    assert.ok(fs.existsSync(path.join(dir, 'stem_s1_a.mp4')), 'the render is not lost');
    const found = await videos.find('stem_s1_a.mp4');
    assert.equal(found!.source, 'local');
    assert.equal(await text(await found!.open(0, 3)), 'clip');
  }
});

test('without MinIO clips stay local, as before', async (t) => {
  const dir = tempOutput(t);
  const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store: null, deleteLocalAfterUpload: true });
  fs.writeFileSync(path.join(dir, 'stem_s1_a.mp4'), 'clip bytes');

  assert.deepEqual(await videos.save(path.join(dir, 'stem_s1_a.mp4'), 'stem_s1_a.mp4'), {
    url: `${BASE}/stem_s1_a.mp4`,
    storage: 'local',
  });
  assert.ok(fs.existsSync(path.join(dir, 'stem_s1_a.mp4')));
  assert.equal(videos.mode, 'local');
  assert.equal(await videos.find('missing.mp4'), null);
});

test("a script's clips are listed from MinIO and the folder together, newest first", async (t) => {
  const dir = tempOutput(t);
  const { store, objects } = memoryStore();
  const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store, deleteLocalAfterUpload: true });
  objects.set('stem_s1_old.mp4', { data: Buffer.from('old'), lastModified: new Date(1_000) });
  objects.set('stem_s2_other.mp4', { data: Buffer.from('x'), lastModified: new Date(5_000) });
  objects.set('quarantine/stem_s1_gone.mp4', { data: Buffer.from('g'), lastModified: new Date(9_000) });
  fs.writeFileSync(path.join(dir, 'stem_s1_new.mp4'), 'newer');

  const listed = await videos.list('stem_s1');

  assert.deepEqual(listed.map((v) => v.filename), ['stem_s1_new.mp4', 'stem_s1_old.mp4']);
  assert.equal(listed[1].url, `${BASE}/stem_s1_old.mp4`);
});

test('a withdrawn clip is quarantined in MinIO and no longer served; idempotent', async (t) => {
  const dir = tempOutput(t);
  const { store, objects } = memoryStore();
  const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store, deleteLocalAfterUpload: true });
  objects.set('stem_s1_a.mp4', { data: Buffer.from('clip'), lastModified: new Date() });

  assert.equal(await videos.quarantine('stem_s1_a.mp4'), 'QUARANTINED');
  assert.equal(await videos.find('stem_s1_a.mp4'), null);
  assert.ok(objects.has('quarantine/stem_s1_a.mp4'), 'moved, not deleted');
  assert.equal(await videos.quarantine('stem_s1_a.mp4'), 'ALREADY_QUARANTINED');
  assert.equal(await videos.quarantine('never_rendered.mp4'), 'NOT_FOUND');
});

test('a clip held both locally and in MinIO is quarantined in both', async (t) => {
  const dir = tempOutput(t);
  const { store, objects } = memoryStore();
  const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store, deleteLocalAfterUpload: false });
  fs.writeFileSync(path.join(dir, 'stem_s1_a.mp4'), 'clip');
  objects.set('stem_s1_a.mp4', { data: Buffer.from('clip'), lastModified: new Date() });

  assert.equal(await videos.quarantine('stem_s1_a.mp4'), 'QUARANTINED');
  assert.equal(await videos.find('stem_s1_a.mp4'), null);
  assert.ok(fs.existsSync(path.join(dir, 'quarantine', 'stem_s1_a.mp4')));
  assert.ok(objects.has('quarantine/stem_s1_a.mp4'));
});

test('backfill uploads earlier clips, quarantined ones under quarantine/, and is safe to rerun', async (t) => {
  const dir = tempOutput(t);
  const { store, objects } = memoryStore();
  const videos = createVideoStore({ outputDir: dir, publicBaseUrl: BASE, store, deleteLocalAfterUpload: true });
  fs.writeFileSync(path.join(dir, 'stem_s1_a.mp4'), 'clip a');
  fs.mkdirSync(path.join(dir, 'quarantine'));
  fs.writeFileSync(path.join(dir, 'quarantine', 'stem_s1_q.mp4'), 'withdrawn');
  fs.mkdirSync(path.join(dir, 'audio'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a clip');

  const first = await videos.backfill();

  assert.deepEqual(first.uploaded, ['stem_s1_a.mp4', 'quarantine/stem_s1_q.mp4']);
  assert.deepEqual(first.failed, []);
  assert.equal(objects.get('quarantine/stem_s1_q.mp4')!.data.toString(), 'withdrawn');
  assert.equal(fs.existsSync(path.join(dir, 'stem_s1_a.mp4')), false);
  assert.ok(fs.existsSync(path.join(dir, 'notes.txt')), 'only MP4s are touched');
  assert.equal(await videos.find('stem_s1_q.mp4'), null, 'a quarantined clip stays unserved');

  const second = await videos.backfill();
  assert.deepEqual(second, { uploaded: [], alreadyStored: [], removedLocal: [], failed: [] });
});

test('backfill refuses to run without MinIO', async (t) => {
  const videos = createVideoStore({ outputDir: tempOutput(t), publicBaseUrl: BASE, store: null, deleteLocalAfterUpload: true });
  await assert.rejects(videos.backfill(), /MinIO is not enabled/);
});

test('Range headers: whole file, ranges, suffixes, and unsatisfiable requests', () => {
  assert.equal(parseByteRange(undefined, 100), null);
  assert.equal(parseByteRange('items=0-5', 100), null);
  assert.deepEqual(parseByteRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(parseByteRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(parseByteRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.equal(parseByteRange('bytes=100-', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=20-10', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=-0', 100), 'unsatisfiable');
});
