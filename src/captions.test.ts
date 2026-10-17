import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignCaptions, captionsUnavailable, type Aligner } from './captions.js';

const scene = (id: string, narration: string, seconds: number) => ({ id, narration, durationInFrames: seconds * 30 });

test('aligned scenes carry their word timings and a full sync summary', async () => {
  const scenes = [scene('a', 'Định luật Ôm', 3), scene('b', 'U bằng I nhân R', 4)];
  const aligner: Aligner = async (_audio, text) => ({
    model: 'faster-whisper-small',
    words: text.split(' ').map((word, i) => ({ text: word, start: i * 0.5, end: i * 0.5 + 0.4 })),
  });
  const sync = await alignCaptions(scenes, [
    { sceneId: 'a', audioPath: 'a.mp3', durationSec: 2.4 },
    { sceneId: 'b', audioPath: 'b.mp3', durationSec: 3.1 },
  ], 30, aligner);

  assert.equal(sync.status, 'ALIGNED');
  assert.equal(sync.model, 'faster-whisper-small');
  assert.deepEqual((scenes[0] as any).captionWords.map((w: any) => w.text), ['Định', 'luật', 'Ôm']);
  assert.deepEqual(sync.scenes[1], {
    sceneId: 'b', status: 'ALIGNED', narrationWords: 5, alignedWords: 5, audioSec: 3.1, sceneSec: 4, lastWordEnd: 2.4,
  });
});

test('a scene Whisper cannot align keeps rendering, without captions, and is reported', async () => {
  const scenes = [scene('a', 'Có lời', 3), scene('b', 'Lỗi', 3), scene('c', '', 3)];
  const aligner: Aligner = async (_audio, text) => {
    if (text === 'Lỗi') throw new Error('alignment 422: Low confidence');
    return { model: 'm', lowConfidenceWords: 1, words: [{ text: 'Có', start: 0, end: 0.3 }, { text: 'lời', start: 0.3, end: 0.7 }] };
  };
  const sync = await alignCaptions(scenes, [
    { sceneId: 'a', audioPath: 'a.mp3', durationSec: 1 },
    { sceneId: 'b', audioPath: 'b.mp3', durationSec: 1 },
  ], 30, aligner);

  assert.equal(sync.status, 'PARTIAL');
  assert.equal(sync.scenes[0].lowConfidenceWords, 1, 'flagged words are reported for QA');
  assert.equal((scenes[1] as any).captionWords, undefined);
  assert.equal(sync.scenes[1].status, 'FAILED');
  assert.match(sync.scenes[1].error ?? '', /422/);
  assert.equal(sync.scenes[2].status, 'SKIPPED', 'a scene without narration has nothing to align');
});

test('without alignment configured the API is told captions are unavailable', () => {
  const sync = captionsUnavailable([scene('a', 'Một hai ba', 3)], 30);
  assert.equal(sync.status, 'UNAVAILABLE');
  assert.equal(sync.scenes[0].narrationWords, 3);
  assert.equal(sync.scenes[0].status, 'SKIPPED');
});
