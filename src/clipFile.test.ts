import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RenderInternals } from '@remotion/renderer';
import { describeClip } from './clipFile.js';

test('the details of a clip are read from the MP4 itself', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stemotion-clip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clip = path.join(dir, 'job-1.mp4');
  const picture = path.join(dir, 'pixel.png');
  fs.writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  await RenderInternals.callFf({
    bin: 'ffmpeg',
    args: ['-nostdin', '-loop', '1', '-framerate', '25', '-i', picture, '-t', '2', '-vf', 'scale=1280:720', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip],
    indent: false,
    logLevel: 'error',
    binariesDirectory: null,
    cancelSignal: undefined,
  });

  const file = await describeClip(clip);
  assert.deepEqual({ ...file, durationSec: Math.round(file.durationSec!) }, {
    name: 'job-1.mp4', sizeBytes: fs.statSync(clip).size, width: 1280, height: 720, fps: 25, durationSec: 2,
  });

  const broken = path.join(dir, 'broken.mp4');
  fs.writeFileSync(broken, 'not a video');
  assert.deepEqual(await describeClip(broken),
    { name: 'broken.mp4', sizeBytes: 11, width: null, height: null, fps: null, durationSec: null });
});
