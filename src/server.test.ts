import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

test('worker compute route auth and narration failure', {timeout: 65000}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stemotion-worker-test-'));
  const callbacks: {jobId: string; status: string}[] = [];
  const callback = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    callbacks.push(JSON.parse(body));
    res.writeHead(200).end('{}');
  });
  callback.listen(0, '127.0.0.1');
  await once(callback, 'listening');
  const callbackUrl = `http://127.0.0.1:${(callback.address() as AddressInfo).port}/callback`;
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  const environment: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT']) {
    if (process.env[key]) environment[key] = process.env[key];
  }
  Object.assign(environment, {
    PORT: String(port), RENDER_SERVICE_KEY: 'test-worker-key', USE_REDIS: 'false',
    USE_TTS: 'true', TTS_PROVIDER: 'fpt', TTS_API_KEY: '', USE_MINIO: 'false',
    API_CALLBACK_URL: callbackUrl, OUTPUT_DIR: path.join(directory, 'output'),
  });
  // Empty cwd prevents dotenv from reading the developer's private .env.
  const worker = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
    fileURLToPath(new URL('./server.ts', import.meta.url))], {
    cwd: directory, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  worker.stdout.resume();
  let startupError = '';
  worker.stderr.on('data', chunk => { startupError = (startupError + chunk.toString()).slice(-3000); });
  const base = `http://127.0.0.1:${port}`;
  const headers = {'Content-Type': 'application/json', 'X-Api-Key': 'test-worker-key'};
  try {
    let ready = false;
    for (let attempt = 0; attempt < 450; attempt++) {
      assert.equal(worker.exitCode, null, 'Worker exited during startup');
      try { ready = (await fetch(`${base}/health`)).ok; } catch { /* startup */ }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, `Worker health did not become ready: ${startupError}`);
    await t.test('TTS compute routes reject missing/wrong keys and accept the correct key', async () => {
      // A cached preview and an empty scene list test HTTP auth without provider calls.
      const text = 'Cached authentication fixture';
      const hash = createHash('sha256').update(JSON.stringify({version:1,text,
        settings:{provider:'fpt',voice:'banmai',speed:0}})).digest('hex');
      const cache = path.join(directory, 'output', 'audio', 'cache');
      await fs.mkdir(cache, {recursive: true});
      await fs.writeFile(path.join(cache, `tts_${hash}.mp3`), 'cached audio fixture');
      for (const route of [
        {url: `/tts-preview?text=${encodeURIComponent(text)}`, method: 'GET'},
        {url: '/sync-durations', method: 'POST'},
      ]) {
        for (const [key, expected] of [[undefined, 401], ['wrong-key', 401], ['test-worker-key', 200]] as const) {
          const response = await fetch(base + route.url, {
            method: route.method,
            headers: {'Content-Type': 'application/json', ...(key ? {'X-Api-Key': key} : {})},
            ...(route.method === 'POST' ? {body: JSON.stringify({script: {scenes: []}})} : {}),
          });
          assert.equal(response.status, expected, `${route.method} ${route.url}`);
          await response.arrayBuffer();
        }
      }
    });
    await t.test('public routes stay open; status and file listing need the key (tunnel-safe)', async () => {
      // Health is for uptime checks; finished clips are played by browsers, which cannot send a key.
      assert.equal((await fetch(`${base}/health`)).status, 200);
      const missingClip = await fetch(`${base}/videos/not-a-clip.mp4`);
      assert.equal(missingClip.status, 404, 'videos are served without a key (404 = no such file)');
      await missingClip.arrayBuffer();
      for (const url of ['/render-status/some-job', '/videos/for-script/some-script']) {
        for (const [key, expected] of [[undefined, 401], ['wrong-key', 401]] as const) {
          const response = await fetch(base + url, {headers: key ? {'X-Api-Key': key} : {}});
          assert.equal(response.status, expected, `${url} without the right key`);
          await response.arrayBuffer();
        }
        const allowed = await fetch(base + url, {headers: {'X-Api-Key': 'test-worker-key'}});
        assert.notEqual(allowed.status, 401, `${url} with the key`);
        await allowed.arrayBuffer();
      }
    });
    await t.test('a withdrawn clip is quarantined: keyed, idempotent, no longer served', async () => {
      const output = path.join(directory, 'output');
      await fs.mkdir(output, {recursive: true});
      await fs.writeFile(path.join(output, 'stem_withdrawn_clip.mp4'), 'clip fixture');
      const served = await fetch(`${base}/videos/stem_withdrawn_clip.mp4`);
      assert.equal(served.status, 200);
      await served.arrayBuffer();
      const quarantine = (name: string, key?: string) => fetch(`${base}/videos/${name}/quarantine`,
        {method: 'POST', headers: key ? {'X-Api-Key': key} : {}});
      for (const key of [undefined, 'wrong-key']) {
        const refused = await quarantine('stem_withdrawn_clip.mp4', key);
        assert.equal(refused.status, 401);
        await refused.arrayBuffer();
      }
      const first = await quarantine('stem_withdrawn_clip.mp4', 'test-worker-key');
      assert.equal(first.status, 200);
      assert.equal((await first.json() as {status: string}).status, 'QUARANTINED');
      const gone = await fetch(`${base}/videos/stem_withdrawn_clip.mp4`);
      assert.equal(gone.status, 404, 'a quarantined clip is not served any more');
      await gone.arrayBuffer();
      assert.equal(await fs.readFile(path.join(output, 'quarantine', 'stem_withdrawn_clip.mp4'), 'utf8'), 'clip fixture',
        'the file is kept, only moved');
      const again = await quarantine('stem_withdrawn_clip.mp4', 'test-worker-key');
      assert.equal(again.status, 200);
      assert.equal((await again.json() as {status: string}).status, 'ALREADY_QUARANTINED');
      const missing = await quarantine('never_rendered.mp4', 'test-worker-key');
      assert.equal(missing.status, 404);
      await missing.arrayBuffer();
      for (const name of [encodeURIComponent('../outside.mp4'), '.hidden.mp4', 'clip.mov']) {
        const invalid = await quarantine(name, 'test-worker-key');
        assert.equal(invalid.status, 400, name);
        await invalid.arrayBuffer();
      }
    });
    await t.test('comment attachments: keyed both ways, never public, removable', async () => {
      const key = '0f8fad5b-d9cb-469f-a165-70867728950e.pdf';
      const call = (method: string, name: string, apiKey?: string, body?: string) => fetch(`${base}/attachments/${name}`,
        {method, headers: {'Content-Type': 'application/octet-stream', ...(apiKey ? {'X-Api-Key': apiKey} : {})}, body});
      for (const method of ['PUT', 'GET', 'DELETE']) for (const wrong of [undefined, 'wrong-key']) {
        const refused = await call(method, key, wrong, method === 'PUT' ? 'x' : undefined);
        assert.equal(refused.status, 401, `${method} ${wrong}`);
        await refused.arrayBuffer();
      }
      const stored = await call('PUT', key, 'test-worker-key', 'nội dung tệp');
      assert.equal(stored.status, 201);
      await stored.arrayBuffer();
      const read = await call('GET', key, 'test-worker-key');
      assert.equal(read.headers.get('content-type'), 'application/pdf');
      assert.equal(await read.text(), 'nội dung tệp');
      for (const url of [`/videos/${key}`, `/videos/${encodeURIComponent('attachments/' + key)}`, `/audio/../attachments/${key}`]) {
        const open = await fetch(base + url);
        assert.notEqual(open.status, 200, url);
        await open.arrayBuffer();
      }
      for (const [name, body, expected] of [['run.exe', 'x', 400], [key, '', 400], [key, 'x'.repeat(10 * 1024 * 1024 + 1), 413]] as const) {
        const refused = await call('PUT', name, 'test-worker-key', body);
        assert.equal(refused.status, expected);
        await refused.arrayBuffer();
      }
      assert.equal((await call('DELETE', key, 'test-worker-key')).status, 204);
      const gone = await call('GET', key, 'test-worker-key');
      assert.equal(gone.status, 404);
      await gone.arrayBuffer();
    });
    await t.test('sync refuses TTS failure instead of returning estimated durations as measured', async () => {
      const response = await fetch(`${base}/sync-durations`, {method:'POST',headers,
        body:JSON.stringify({script:{scenes:[{id:'no-audio',narration:'No provider credential fixture',durationInFrames:150}]}})});
      assert.equal(response.status,500);
      const body=await response.json() as {success?:boolean};
      assert.notEqual(body.success,true);
    });
    await t.test('Vbee notification cannot create or complete a render job', async () => {
      const response=await fetch(`${base}/tts/vbee/notify`, {method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({requestId:'spoof',status:'COMPLETED',audioLink:'https://untrusted.example/a.mp3'})});
      assert.equal(response.status,204);
      const job=await fetch(`${base}/render-status/spoof`,{headers});
      assert.equal(job.status,404);
    });
    await t.test('required TTS failure marks the job FAILED before rendering', async () => {
    const response = await fetch(`${base}/render`, {method: 'POST', headers, body: JSON.stringify({
      jobId: 'required-tts-failure', composition: 'FullSTEMVideo', fps: 30, callbackUrl,
      inputProps: {script: {fps: 30, scenes: [{id: 'one', narration: 'Required narration', durationInFrames: 30}]}},
    })});
    assert.equal(response.status, 202);
    let status: any;
    for (let attempt = 0; attempt < 80; attempt++) {
      status = await (await fetch(`${base}/render-status/required-tts-failure`, {headers})).json();
      if (status.status === 'FAILED') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(status.status, 'FAILED');
    assert.match(status.errorMessage, /FPT|credential/i);
    for (let attempt = 0; attempt < 40 && !callbacks.some(c => c.status === 'FAILED'); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(callbacks.some(c => c.status === 'FAILED'));
    assert.ok(!callbacks.some(c => c.status === 'COMPLETED'));
    });
  } finally {
    const exited = once(worker, 'exit');
    worker.kill();
    await exited;
    callback.closeAllConnections();
    await new Promise<void>(resolve => callback.close(() => resolve()));
    await fs.rm(directory, {recursive: true, force: true});
  }
});


test('worker fails fast on startup when TTS_PROVIDER=free', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stemotion-worker-free-'));
  const environment: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT']) {
    if (process.env[key]) environment[key] = process.env[key];
  }
  Object.assign(environment, {
    PORT: '0', RENDER_SERVICE_KEY: 'test-key',
    TTS_PROVIDER: 'free',
  });
  const worker = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
    fileURLToPath(new URL('./server.ts', import.meta.url))], {
    cwd: directory, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  worker.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const [code] = await once(worker, 'exit');
  assert.notEqual(code, 0, 'Worker should exit with failure');
  assert.match(stderr, /free provider removed, use fpt\|google\|vbee\|none/);
  await fs.rm(directory, {recursive: true, force: true});
});
