import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {config, validateTtsProvider} from './config.js';
import {synthesizeNarration, synthesizeSingleText, type NarrationProviders} from './tts.js';

test('disabled narration returns null without providers or audio directories', async () => {
  const previous = {...config.tts};
  const output = config.outputDir;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stemotion-tts-off-'));
  try {
    config.tts.enabled = false;
    config.outputDir = directory;
    const unexpected = async () => { assert.fail('Disabled TTS called a provider'); };
    assert.equal(await synthesizeNarration('off', [{sceneId: 'one', text: 'Narration'}], 'banmai',
      {fpt: unexpected, gcloud: unexpected}), null);
    assert.deepEqual(await fs.readdir(directory), []);
  } finally {
    Object.assign(config.tts, previous);
    config.outputDir = output;
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('configured provider receives each scene and per-job voice without fallback', async () => {
  const previous = {...config.tts};
  const output = config.outputDir;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stemotion-tts-dispatch-'));
  try {
    config.tts.enabled = true;
    config.outputDir = directory;
    for (const [setting, selected, reported] of [
      ['fpt', 'fpt', 'fpt'], ['gcloud', 'gcloud', 'google'],
      ['google', 'gcloud', 'google'],
    ] as const) {
      Object.assign(config.tts, {provider: setting});
      for (const voice of ['banmai', 'leminh']) {
        const calls: {name: string; text: string; voice?: string}[] = [];
        const mock = (name: string) => async (text: string, file: string, chosen?: string) => {
          calls.push({name, text, voice: chosen});
          await fs.writeFile(file, 'fixture audio');
          return 1.25;
        };
        const providers: NarrationProviders = {fpt: mock('fpt'), gcloud: mock('gcloud')};
        const track = await synthesizeNarration(`${setting}-${voice}`, [
          {sceneId: 'one', text: 'First narration'}, {sceneId: 'blank', text: ' '},
          {sceneId: 'two', text: 'Second narration'},
        ], voice, providers);
        assert.equal(track?.provider, reported);
        assert.equal(track?.segments.length, 2);
        assert.deepEqual(calls.map(c => c.name), [selected, selected]);
        assert.deepEqual(calls.map(c => c.text), ['First narration', 'Second narration']);
        assert.deepEqual(calls.map(c => c.voice), [voice, voice]);
      }
    }
  } finally {
    Object.assign(config.tts, previous);
    config.outputDir = output;
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('required narration rejects null, invalid durations, empty audio and provider errors', async () => {
  const previous = {...config.tts};
  const output = config.outputDir;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stemotion-tts-fail-'));
  try {
    config.tts.enabled = true;
    config.outputDir = directory;
    for (const setting of ['fpt', 'gcloud']) {
      Object.assign(config.tts, {provider: setting});
      for (const duration of [null, NaN, Infinity, 0, -1]) {
        const provider = async () => duration;
        await assert.rejects(synthesizeNarration('invalid', [{sceneId: 'one', text: 'Required'}],
          'banmai', {fpt: provider, gcloud: provider}), /TTS failed/);
      }
      const empty = async (_text: string, file: string) => { await fs.writeFile(file, ''); return 1; };
      await assert.rejects(synthesizeNarration('empty', [{sceneId: 'one', text: 'Required'}],
        'banmai', {fpt: empty, gcloud: empty}), /empty audio/);
      const failure = async () => { throw new Error('mock provider failure'); };
      await assert.rejects(synthesizeNarration('failed', [{sceneId: 'one', text: 'Required'}],
        'banmai', {fpt: failure, gcloud: failure}), /mock provider failure/);
    }
  } finally {
    Object.assign(config.tts, previous);
    config.outputDir = output;
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('TTS_PROVIDER=free produces a clear configuration error and rejects dispatch without external calls', async () => {
  assert.throws(
    () => validateTtsProvider('free'),
    /free provider removed, use fpt\|google\|vbee\|none/
  );

  const previous = {...config.tts};
  try {
    Object.assign(config.tts, {provider: 'free'});
    await assert.rejects(
      synthesizeSingleText('hello', 'unused.mp3'),
      /free provider removed, use fpt\|google\|vbee\|none/
    );
  } finally {
    Object.assign(config.tts, previous);
  }
});
