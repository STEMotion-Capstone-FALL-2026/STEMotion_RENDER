import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {synthesizeGoogleCloud} from './googleCloudNarration.js';

test('Google API key travels only in the header; audio and per-job voice survive', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stemotion-google-'));
  const output = path.join(directory, 'audio.mp3');
  const apiKey = 'test-sensitive-key';
  try {
    const duration = await synthesizeGoogleCloud('Hello', output, {apiKey, voice: 'vi-VN-Wavenet-A', speed: 1,
      measure: () => 1250,
      fetcher: (async (url, init) => {
        assert.equal(url, 'https://texttospeech.googleapis.com/v1/text:synthesize');
        assert.equal(String(url).includes(apiKey), false);
        assert.equal(String(init?.body).includes(apiKey), false);
        assert.equal(new Headers(init?.headers).get('x-goog-api-key'), apiKey);
        assert.equal(JSON.parse(String(init?.body)).voice.name, 'vi-VN-Wavenet-A');
        return Response.json({audioContent: Buffer.from('test audio').toString('base64')});
      }) as typeof fetch});
    assert.equal(duration, 1.25);
    assert.equal(fs.readFileSync(output, 'utf8'), 'test audio');
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
});

test('HTTP and network failures never log or propagate credential-bearing details', async () => {
  const original = console.warn;
  const logs: string[] = [];
  console.warn = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  try {
    const base = {apiKey: 'test-sensitive-key', voice: '', speed: 1};
    assert.equal(await synthesizeGoogleCloud('Hello', 'unused.mp3', {...base,
      fetcher: (async () => {throw new Error('URL?key=test-sensitive-key');}) as typeof fetch}), null);
    assert.equal(await synthesizeGoogleCloud('Hello', 'unused.mp3', {...base,
      fetcher: (async () => new Response('test-sensitive-key', {status: 403})) as typeof fetch}), null);
    assert.equal(logs.length, 2);
    assert.equal(logs.join(' ').includes(base.apiKey), false);
    assert.equal(logs.join(' ').includes('?key='), false);
  } finally {console.warn = original;}
});
