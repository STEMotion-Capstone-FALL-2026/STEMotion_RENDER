import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {measureAudio} from './fptNarration.js';

export interface VbeeOptions {
  appId: string; accessToken: string; voice: string; speed: number;
  webhookUrl: string; paidRequestsEnabled: boolean; cacheDir: string;
  audioHosts: string[]; maxPolls?: number;
  fetcher?: typeof fetch; wait?: (ms: number) => Promise<void>; measure?: (file: string) => Promise<number>;
}

const pending = new Map<string, Promise<number>>();
const endpoint = 'https://api.vbee.vn/v1/tts';
const REDIRECTS = [301, 302, 303, 307, 308];

/**
 * Whether a host is on the audio allow-list. An entry may hold one or more '*', each standing for
 * a run of letters, digits and dashes inside one DNS label, because Vbee spreads its audio over
 * several S3 buckets (vbee-studio-tmp, vbee-studio2-3, ...): 'vbee*.s3.ap-southeast-1.amazonaws.com'.
 */
export function audioHostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase();
  return allowed.some((entry) => {
    const e = entry.trim().toLowerCase();
    if (!e.includes('*')) return e === h;
    const pattern = e.split('*').map((part) => part.replace(/[.\-]/g, (c) => `\\${c}`)).join('[a-z0-9-]*');
    return new RegExp(`^${pattern}$`).test(h);
  });
}

function allowedAudioUrl(raw: unknown, base: URL | undefined, allowed: string[]): URL {
  let url: URL;
  try { url = new URL(String(raw ?? ''), base); } catch { throw new Error('Vbee returned no audio URL'); }
  if (!raw || url.protocol !== 'https:' || url.username || url.password || !audioHostAllowed(url.hostname, allowed)) {
    throw new Error(`Vbee audio host is not allowed: ${url.hostname || 'none'}`);
  }
  return url;
}

async function readBounded(response: Response, limit: number): Promise<Buffer> {
  if (!response.body) throw new Error('Vbee returned no body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw new Error('Vbee response exceeds size limit');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}

/** Batch v1 contract: authenticated polling is authoritative; webhook never changes job state. */
export async function synthesizeVbee(text: string, outPath: string, options: VbeeOptions): Promise<number> {
  if (!options.appId.trim() || !options.accessToken.trim() || !options.voice.trim()) throw new Error('Vbee app ID, token and voice are required');
  if (!options.paidRequestsEnabled) throw new Error('Vbee paid requests are disabled');
  if (!text.trim() || Array.from(text).length > 5000) throw new Error('Vbee scene text must contain 1–5000 characters');
  if (!/^[A-Za-z][A-Za-z0-9_-]{1,127}$/.test(options.voice)) throw new Error('Invalid Vbee voice code');
  if (!Number.isFinite(options.speed) || options.speed < .25 || options.speed > 1.9) throw new Error('Vbee speed must be 0.25–1.9');
  let webhook: URL;
  try { webhook = new URL(options.webhookUrl); } catch { throw new Error('Vbee requires a public HTTPS webhook URL'); }
  if (webhook.protocol !== 'https:' || webhook.username || webhook.password) throw new Error('Vbee requires a public HTTPS webhook URL');
  const fetcher = options.fetcher ?? fetch;
  const wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const measure = options.measure ?? measureAudio;
  const hash = createHash('sha256').update(JSON.stringify({version:1, text:text.trim(), app:options.appId,
    voice:options.voice, speed:options.speed, format:'mp3', bitrate:128})).digest('hex');
  const cached = path.join(options.cacheDir, `${hash}.mp3`);
  const copyResult = async () => {
    const duration = await measure(cached);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Vbee audio has no valid measured duration');
    await fs.mkdir(path.dirname(outPath), {recursive:true});
    await fs.copyFile(cached, outPath);
    return duration;
  };
  try {
    const stat = await fs.stat(cached);
    if (stat.size > 0 && stat.size <= 20 * 1024 * 1024) return await copyResult();
  } catch { /* Cache missing/corrupt: synthesize explicitly, never invent duration. */ }
  const existing = pending.get(cached);
  if (existing) { await existing; return copyResult(); }
  const work = async () => {
    const headers = {'Authorization': `Bearer ${options.accessToken}`, 'App-Id': options.appId, 'Content-Type':'application/json'};
    const json = async (response: Response) => {
      if (!response.ok) throw new Error(`Vbee HTTP ${response.status}`);
      const body = JSON.parse((await readBounded(response, 1024*1024)).toString('utf8'));
      if (body.error) throw new Error('Vbee rejected the request');
      return body;
    };
    // Do not retry creation: a timed-out POST may already have consumed credits.
    const submitted = await json(await fetcher(endpoint, {method:'POST', headers,
      body:JSON.stringify({text:text.trim(), mode:'async', voiceCode:options.voice, outputFormat:'mp3',
        bitrate:128, speed:options.speed, webhookUrl:options.webhookUrl}), redirect:'error', signal:AbortSignal.timeout(20000)}));
    if (typeof submitted.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(submitted.requestId)) throw new Error('Vbee returned no valid request ID');
    const deadline = Date.now()+180000;
    let audioLinkRefreshes = 0;
    for (let attempt=0; attempt < (options.maxPolls ?? 60) && Date.now()<deadline; attempt++) {
      await wait(2000);
      const status = await json(await fetcher(`${endpoint}/requests/${encodeURIComponent(submitted.requestId)}`,
        {headers, redirect:'error', signal:AbortSignal.timeout(15000)}));
      if (status.requestId !== submitted.requestId) throw new Error('Vbee response request ID mismatch');
      if (status.status === 'FAILED') throw new Error('Vbee synthesis failed');
      if (status.status === 'PROCESSING') continue;
      if (status.status !== 'COMPLETED') throw new Error('Vbee returned an unknown request status');
      let audioUrl = allowedAudioUrl(status.audioLink, undefined, options.audioHosts);
      let audio = await fetcher(audioUrl, {redirect:'manual', signal:AbortSignal.timeout(20000)});
      // The link is a vbee.vn short link that answers 302 with a signed S3 URL. Follow at most two
      // hops, each checked against the allow-list again, and never send credentials along.
      for (let hop = 0; REDIRECTS.includes(audio.status) && hop < 2; hop++) {
        const next = allowedAudioUrl(audio.headers.get('location'), audioUrl, options.audioHosts);
        await audio.body?.cancel();
        audioUrl = next;
        audio = await fetcher(audioUrl, {redirect:'manual', signal:AbortSignal.timeout(20000)});
      }
      // Signed audio URLs expire independently of the completed request. Re-read the same
      // authenticated request once for a fresh URL; never submit another paid synthesis.
      if ([401, 403, 410].includes(audio.status) && audioLinkRefreshes < 1) {
        audioLinkRefreshes++;
        await audio.body?.cancel();
        continue;
      }
      if (!audio.ok || !/^(audio\/|application\/octet-stream)/i.test(audio.headers.get('content-type') ?? '')) throw new Error('Vbee returned invalid audio');
      const bytes = await readBounded(audio, 20*1024*1024);
      if (!bytes.length) throw new Error('Vbee returned empty audio');
      await fs.mkdir(options.cacheDir, {recursive:true});
      const tmp = `${cached}.tmp`;
      try {
        await fs.writeFile(tmp, bytes);
        const duration = await measure(tmp);
        if (!Number.isFinite(duration) || duration <= 0) throw new Error('Vbee audio has no valid measured duration');
        await fs.rename(tmp, cached);
        return duration;
      } finally { await fs.rm(tmp, {force:true}); }
    }
    throw new Error('Vbee audio was not ready within bounded polling');
  };
  const job = work().catch((error: unknown) => {
    // The cause names a step (HTTP status, request state, host), never a credential.
    console.warn('[vbee] synthesis failed:', error instanceof Error ? error.message : String(error));
    throw new Error('Vbee synthesis failed; check configuration, quota and provider status (no fallback)');
  });
  pending.set(cached, job);
  try { await job; return await copyResult(); }
  finally { pending.delete(cached); }
}
